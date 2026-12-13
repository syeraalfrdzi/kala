// Exercises the daily-limit path end to end against a fake chrome API:
// warning notification -> block -> snooze -> re-block after snooze expires.
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import type { ResponseFor, WorkerRequest } from '../src/lib/messages.ts';

/* ------------------------------------------------------------ fake chrome */

type Listener = (...args: unknown[]) => unknown;
/** A fake chrome event: just enough for `addListener`. */
interface FakeEvent { addListener: (fn: Listener) => void }
/** The slice of chrome.tabs.Tab these tests read. */
interface FakeTab { id: number; url: string; active: boolean; audible: boolean }
/** The slice of a notification these tests read. */
interface FakeNotification { title: string; message: string }

const L: Record<string, Listener[]> = {};                       // registered listeners
const on = (name: string): FakeEvent => ({ addListener: (fn) => { (L[name] ||= []).push(fn); } });
const fire = async (name: string, ...args: unknown[]): Promise<void> => { for (const fn of L[name] || []) await fn(...args); };

let now = new Date().setHours(10, 0, 0, 0);   // today at 10:00, as a timestamp
const realNow = Date.now;
Date.now = () => now;
const advance = (ms: number): void => { now += ms; };

let sessionStore: Record<string, unknown> = {};
const notifications: FakeNotification[] = [];
const tabUpdates: { id: number; url: string }[] = [];
let activeTab: FakeTab = { id: 1, url: 'https://www.youtube.com/watch?v=x', active: true, audible: false };

const fakeChrome = {
  storage: {
    session: {
      get: async (keys: string | string[]) => {
        const k = Array.isArray(keys) ? keys : [keys];
        return Object.fromEntries(k.filter((x) => x in sessionStore).map((x) => [x, sessionStore[x]]));
      },
      set: async (obj: Record<string, unknown>) => { Object.assign(sessionStore, obj); }
    }
  },
  tabs: {
    query: async (q: { url?: string[] }) => (q.url ? allTabs.filter((t) => matches(t, q.url!)) : [activeTab]),
    // Real Chrome fires tabs.onUpdated when a tab is navigated, so the fake
    // must too - otherwise the block path is never exercised properly.
    update: async (id: number, props: { url: string }) => {
      tabUpdates.push({ id, url: props.url });
      const tab = allTabs.find((t) => t.id === id);
      if (tab) tab.url = props.url;
      if (activeTab.id === id) activeTab = { ...activeTab, url: props.url };
      await fire('tabs.onUpdated', id, { url: props.url }, tab || activeTab);
    },
    onActivated: on('tabs.onActivated'),
    onUpdated: on('tabs.onUpdated'),
    onRemoved: on('tabs.onRemoved')
  },
  windows: {
    WINDOW_ID_NONE: -1,
    getLastFocused: async () => ({ focused: true }),
    onFocusChanged: on('windows.onFocusChanged')
  },
  idle: {
    setDetectionInterval: () => {},
    onStateChanged: on('idle.onStateChanged')
  },
  alarms: {
    create: async () => {},
    get: async () => ({ name: 'dst-flush' }),
    onAlarm: on('alarms.onAlarm')
  },
  action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
  notifications: { create: (o: FakeNotification) => notifications.push(o) },
  runtime: {
    getURL: (p: string) => `chrome-extension://fake/${p}`,
    onInstalled: on('runtime.onInstalled'),
    onStartup: on('runtime.onStartup'),
    onMessage: on('runtime.onMessage')
  }
};
// The fake is deliberately partial, so it is only trusted as `typeof chrome` here.
globalThis.chrome = fakeChrome as unknown as typeof chrome;

let allTabs: FakeTab[] = [activeTab];
const matches = (tab: { url: string }, patterns: string[]): boolean =>
  patterns.some((p) => {
    const host = p.replace('*://', '').replace('/*', '');
    const h = new URL(tab.url).hostname;
    return host.startsWith('*.') ? h.endsWith(host.slice(1)) : h === host;
  });

const sendMessage = <R extends WorkerRequest>(msg: R, sender: chrome.runtime.MessageSender = {}) =>
  new Promise<ResponseFor<R>>((res) => fire('runtime.onMessage', msg, sender, res));

/* --------------------------------------------------------------- the test */

const db = await import('../src/lib/db.ts');
await db.saveSettings({ limits: { 'youtube.com': 10 }, warnAtPercent: 80, blockOnLimit: true });
await import('../src/background/index.ts');
await fire('runtime.onInstalled');

let pass = 0;
const t = async (name: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); pass++; console.log('  ok  ', name); }
  catch (e) { console.error('  FAIL', name, '\n       ', (e as Error).message); process.exitCode = 1; }
};

/** Simulate n minutes of browsing: the alarm fires once per minute. */
async function browse(minutes: number): Promise<void> {
  for (let i = 0; i < minutes; i++) {
    advance(60 * 1000);
    await fire('alarms.onAlarm', { name: 'dst-flush' });
  }
}

await t('time accumulates while the alarm ticks', async () => {
  await browse(5);
  assert.equal(await db.getTodaySeconds('youtube.com'), 300);
});

await t('warning notification fires at 80% of the limit, once', async () => {
  await browse(3);                                  // 8 of 10 min = 80%
  const warns = notifications.filter((n) => n.title.startsWith('Almost up'));
  assert.equal(warns.length, 1, 'exactly one warning');
  assert.match(warns[0].message, /8 min of your 10 min limit/);
  await browse(1);                                  // 9 min, still under
  assert.equal(notifications.filter((n) => n.title.startsWith('Almost up')).length, 1,
    'the warning does not repeat');
});

await t('tabs are redirected to the block page once the limit is passed', async () => {
  await browse(1);                                  // 10 min = at the limit
  assert.equal(tabUpdates.length, 1, 'one redirect');
  const u = new URL(tabUpdates[0].url);
  assert.match(u.pathname, /blocked\.html$/);
  assert.equal(u.searchParams.get('d'), 'youtube.com');
  assert.equal(u.searchParams.get('l'), '10');
  assert.equal(u.searchParams.get('from'), 'https://www.youtube.com/watch?v=x');
  assert.equal(notifications.filter((n) => n.title.startsWith('Limit reached')).length, 1);
});

await t('www subdomain is caught by the block pattern', async () => {
  assert.ok(matches({ url: 'https://www.youtube.com/x' }, ['*://youtube.com/*', '*://*.youtube.com/*']));
  assert.ok(!matches({ url: 'https://notyoutube.com/x' }, ['*://youtube.com/*', '*://*.youtube.com/*']));
});

await t('the clock stops while the block page is open', async () => {
  // The redirect above already moved the tab; no manual fix-up needed.
  assert.match(activeTab.url, /blocked\.html/);
  const before = await db.getTodaySeconds('youtube.com');
  await browse(3);
  assert.equal(await db.getTodaySeconds('youtube.com'), before,
    'an extension page is not tracked');
});

await t('snooze suppresses blocking for its window', async () => {
  await sendMessage({ type: 'snooze', domain: 'youtube.com', minutes: 5 });
  activeTab = { id: 1, url: 'https://www.youtube.com/watch?v=x', active: true, audible: false };
  allTabs = [activeTab];
  const redirectsBefore = tabUpdates.length;
  await browse(3);                                  // inside the snooze window
  assert.equal(tabUpdates.length, redirectsBefore, 'no redirect while snoozed');
  assert.ok(await db.getTodaySeconds('youtube.com') > 600, 'time still gets recorded');
});

await t('blocking resumes once the snooze expires', async () => {
  const redirectsBefore = tabUpdates.length;
  await browse(3);                                  // snooze (5 min) has lapsed
  assert.ok(tabUpdates.length > redirectsBefore, 'redirected again');
});

await t('opening the domain fresh is blocked on navigation, not a minute later', async () => {
  tabUpdates.length = 0;
  const tab = { id: 2, url: 'https://youtube.com/feed', active: true, audible: false };
  allTabs = [tab];
  await fire('tabs.onUpdated', 2, { url: tab.url }, tab);
  assert.ok(tabUpdates.some((u) => u.url.includes('blocked.html')), 'blocked immediately');
});

await t('a domain with no limit is never blocked', async () => {
  tabUpdates.length = 0;
  const tab = { id: 3, url: 'https://wikipedia.org/wiki/Time', active: true, audible: false };
  activeTab = tab; allTabs = [tab];
  await fire('tabs.onUpdated', 3, { url: tab.url }, tab);
  await browse(20);
  assert.equal(tabUpdates.length, 0);
  assert.ok(await db.getTodaySeconds('wikipedia.org') > 0, 'but it is still tracked');
});

await t('events firing together do not count the same slice twice', async () => {
  const before = await db.getTodaySeconds('wikipedia.org');
  advance(60 * 1000);
  await Promise.all([
    fire('tabs.onActivated', { tabId: 3 }),
    fire('windows.onFocusChanged', 1),
    fire('alarms.onAlarm', { name: 'dst-flush' })
  ]);
  assert.equal(await db.getTodaySeconds('wikipedia.org'), before + 60);
});

await t('a limit covers its own domain, not its other subdomains', async () => {
  tabUpdates.length = 0;
  const music = { id: 4, url: 'https://music.youtube.com/listen', active: false, audible: false };
  const yt = { id: 5, url: 'https://www.youtube.com/watch?v=y', active: true, audible: false };
  activeTab = yt; allTabs = [music, yt];
  await fire('tabs.onUpdated', 5, { url: yt.url }, yt);
  assert.ok(tabUpdates.some((u) => u.id === 5 && u.url.includes('blocked.html')), 'youtube.com blocked');
  assert.ok(!tabUpdates.some((u) => u.id === 4), 'music.youtube.com stays open');
});

await t('old data is pruned by the flush alarm, at most once a day', async () => {
  const old = now - 40 * 24 * 3600 * 1000;
  const oldSlice = { domain: 'old.example', path: '', seconds: 60, startedAt: old, endedAt: old + 60000 };
  await db.addTime(oldSlice);
  await db.saveSettings({ retentionDays: 30 });
  advance(60 * 1000);
  await fire('alarms.onAlarm', { name: 'dst-flush' });
  assert.ok(!(await db.getAllRows()).some((r) => r.domain === 'old.example'), 'pruned');
  await db.addTime(oldSlice);
  advance(60 * 1000);
  await fire('alarms.onAlarm', { name: 'dst-flush' });
  assert.ok((await db.getAllRows()).some((r) => r.domain === 'old.example'), 'not again the same day');
});

Date.now = realNow;
console.log(`\n${pass} checks passed`);
