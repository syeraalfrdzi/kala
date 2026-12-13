// Block sets: the pure rules first, then the service worker path end to end
// against a fake chrome API (schedule, allowance, exception, lockdown, focus).
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import type { BlockSet } from '../src/lib/blocksets.ts';
import type { ResponseFor, WorkerRequest } from '../src/lib/messages.ts';

const MIN = 60 * 1000;

let pass = 0;
const t = async (name: string, fn: () => void | Promise<void>): Promise<void> => {
  try {
    await fn();
    pass++;
    console.log('  ok  ', name);
  } catch (e) {
    console.error('  FAIL', name, '\n       ', (e as Error).message);
    process.exitCode = 1;
  }
};

/* ------------------------------------------------------------- pure rules */

const bs = await import('../src/lib/blocksets.ts');
const at = (h: number, m = 0): number => {
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d.getTime();
};
const base = (over: Partial<BlockSet> = {}): BlockSet => ({
  ...bs.newBlockSet('Test'),
  sites: ['youtube.com'],
  ...over
});

await t('site lists are cleaned up from free-form text', async () => {
  assert.deepEqual(
    bs.parseSites('https://www.YouTube.com/watch?v=1\nreddit.com, +old.reddit.com\n*.x.com  *'),
    ['youtube.com', 'reddit.com', '+old.reddit.com', 'x.com', '*']
  );
});

await t('subdomains match, look-alikes do not, exceptions win', async () => {
  const sites = ['reddit.com', '+old.reddit.com'];
  assert.ok(bs.matchSite('www.reddit.com', sites));
  assert.ok(bs.matchSite('new.reddit.com', sites));
  assert.ok(!bs.matchSite('old.reddit.com', sites));
  assert.ok(!bs.matchSite('notreddit.com', sites));
  assert.ok(bs.matchSite('anything.org', ['*', '+wikipedia.org']));
  assert.ok(!bs.matchSite('en.wikipedia.org', ['*', '+wikipedia.org']));
});

await t('periods parse, normalise, and reject nonsense', async () => {
  const ok = bs.parsePeriods('13:00-17:00, 900-1200');
  assert.equal(ok.normalized, '0900-1200, 1300-1700');
  assert.equal(bs.parsePeriods('').ok, true);
  assert.equal(bs.parsePeriods('0900').ok, false);
  assert.equal(bs.parsePeriods('0960-1000').ok, false);
  assert.match(bs.parsePeriods('2200-0600').error!, /overnight/);
});

await t('a time period blocks inside it and only on active days', async () => {
  const set = base({ periods: '0900-1700' });
  const inside = bs.evaluate(set, { now: at(10) });
  assert.equal(inside.reason, 'period');
  assert.equal(inside.until, at(17));
  assert.equal(bs.evaluate(set, { now: at(18) }).blocked, false);
  const otherDays = base({ periods: '0900-1700', days: [(new Date().getDay() + 1) % 7] });
  assert.equal(bs.evaluate(otherDays, { now: at(10) }).blocked, false);
});

await t('an allowance blocks once used, until the window rolls over', async () => {
  const set = base({ limitMinutes: 10, limitPeriod: 'hour' });
  assert.equal(bs.evaluate(set, { now: at(10, 20), used: 599 }).blocked, false);
  const over = bs.evaluate(set, { now: at(10, 20), used: 600 });
  assert.equal(over.reason, 'limit');
  assert.equal(over.until, at(11));
  // Usage recorded in the 10 o'clock window is gone at 11.
  const entry = bs.addUsage(null, set, 600, at(10, 20));
  assert.equal(bs.usedSeconds(entry, set, at(10, 59)), 600);
  assert.equal(bs.usedSeconds(entry, set, at(11, 0)), 0);
});

await t('"allowance only inside the times" frees the rest of the day', async () => {
  const set = base({ periods: '0900-1700', limitMinutes: 10, limitWithinPeriods: true });
  assert.equal(bs.evaluate(set, { now: at(10), used: 0 }).blocked, false, 'allowance left');
  assert.equal(bs.evaluate(set, { now: at(10), used: 600 }).reason, 'limit');
  assert.equal(bs.evaluate(set, { now: at(18), used: 600 }).blocked, false, 'outside the times');
  assert.equal(bs.countsTowardLimit(set, at(10)), true);
  assert.equal(bs.countsTowardLimit(set, at(18)), false);
});

await t('lockdown overrides a disabled set; focus needs the option', async () => {
  const off = base({ enabled: false, periods: '0000-2400' });
  assert.equal(bs.evaluate(off, { now: at(10) }).blocked, false);
  assert.equal(bs.evaluate(off, { now: at(10), lockdownUntil: at(11) }).reason, 'lockdown');
  assert.equal(bs.evaluate(base(), { now: at(10), focusUntil: at(11) }).blocked, false);
  assert.equal(
    bs.evaluate(base({ blockDuringFocus: true }), { now: at(10), focusUntil: at(11) }).reason,
    'focus'
  );
});

await t('the week window starts on Monday', async () => {
  const start = new Date(bs.limitWindowStart(Date.now(), 'week'));
  assert.equal(start.getDay(), 1);
  assert.equal(bs.limitWindowEnd(Date.now(), 'week') - start.getTime() > 6 * 24 * 60 * MIN, true);
});

/* ------------------------------------------------------------ fake chrome */

type Listener = (...args: unknown[]) => unknown;
/** A fake chrome event: just enough for `addListener`. */
interface FakeEvent {
  addListener: (fn: Listener) => void;
}
/** The slice of chrome.tabs.Tab these tests read. */
interface FakeTab {
  id: number;
  url: string;
  active: boolean;
  audible: boolean;
}
/** The slice of a notification these tests read. */
interface FakeNotification {
  title: string;
  message: string;
}
/** What the worker passes to chrome.alarms.create (a one-shot or a repeating alarm). */
interface FakeAlarmInfo {
  when?: number;
  periodInMinutes?: number;
}

const L: Record<string, Listener[]> = {};
const on = (name: string): FakeEvent => ({
  addListener: (fn) => {
    (L[name] ||= []).push(fn);
  }
});
const fire = async (name: string, ...args: unknown[]): Promise<void> => {
  for (const fn of L[name] || []) await fn(...args);
};

let now = at(8, 0);
const realNow = Date.now;
Date.now = () => now;

const sessionStore: Record<string, unknown> = {};
const alarms: Record<string, FakeAlarmInfo> = {};
const tabUpdates: { id: number; url: string }[] = [];
const menus: chrome.contextMenus.CreateProperties[] = [];
const created: string[] = [];
const notes: FakeNotification[] = [];
let tabs: FakeTab[] = [];
const open = (id: number, url: string): FakeTab => {
  const tab = { id, url, active: id === 1, audible: false };
  tabs.push(tab);
  return tab;
};

const fakeChrome = {
  storage: {
    session: {
      get: async (keys: string[]) =>
        Object.fromEntries(
          keys.filter((x) => x in sessionStore).map((x) => [x, structuredClone(sessionStore[x])])
        ),
      set: async (obj: Record<string, unknown>) => {
        Object.assign(sessionStore, structuredClone(obj));
      }
    }
  },
  tabs: {
    query: async (q: { active?: boolean }) =>
      q.active ? tabs.filter((x) => x.active).slice(0, 1) : [...tabs],
    create: async (props: { url: string }) => {
      created.push(props.url);
    },
    update: async (id: number, props: { url: string }) => {
      tabUpdates.push({ id, url: props.url });
      const tab = tabs.find((x) => x.id === id);
      if (tab) tab.url = props.url;
      await fire('tabs.onUpdated', id, { url: props.url }, tab);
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
  idle: { setDetectionInterval: () => {}, onStateChanged: on('idle.onStateChanged') },
  alarms: {
    create: async (name: string, info: FakeAlarmInfo) => {
      alarms[name] = info;
    },
    clear: async (name: string) => {
      delete alarms[name];
    },
    get: async (name: string) => alarms[name],
    onAlarm: on('alarms.onAlarm')
  },
  action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
  notifications: { create: (o: FakeNotification) => notes.push(o) },
  contextMenus: {
    removeAll: (cb?: () => void) => {
      menus.length = 0;
      cb?.();
    },
    create: (props: chrome.contextMenus.CreateProperties, cb?: () => void) => {
      menus.push(props);
      cb?.();
    },
    onClicked: on('contextMenus.onClicked')
  },
  runtime: {
    getURL: (p: string) => `chrome-extension://fake/${p}`,
    onInstalled: on('runtime.onInstalled'),
    onStartup: on('runtime.onStartup'),
    onMessage: on('runtime.onMessage')
  }
};

// The fake is deliberately partial, so it is only trusted as `typeof chrome` here.
globalThis.chrome = fakeChrome as unknown as typeof chrome;

const send = <R extends WorkerRequest>(msg: R) =>
  new Promise<ResponseFor<R>>((res) => fire('runtime.onMessage', msg, {}, res));
const blockedParams = (tab: FakeTab): URLSearchParams => new URL(tab.url).searchParams;
const isBlocked = (tab: FakeTab): boolean => tab.url.includes('blocked.html');

/** Move the clock forward a minute at a time, firing the flush alarm. */
async function browse(minutes: number): Promise<void> {
  for (let i = 0; i < minutes; i++) {
    now += MIN;
    await fire('alarms.onAlarm', { name: 'dst-flush' });
  }
}
/** Put a tab back on a real page, as if the user navigated there. */
async function visit(tab: FakeTab, url: string): Promise<void> {
  tab.url = url;
  await fire('tabs.onUpdated', tab.id, { url }, tab);
}

const db = await import('../src/lib/db.ts');
/** The success branch of a lockdown answer (the other branch is a Failure without `until`). */
type LockdownGranted = Extract<
  ResponseFor<{ type: 'lockdown'; setId: string; minutes: number }>,
  { ok: true }
>;
const work = base({
  id: 'work',
  name: 'Work hours',
  sites: ['reddit.com', '+old.reddit.com'],
  periods: '0900-1700'
});
const video = base({
  id: 'video',
  name: 'Video',
  sites: ['youtube.com'],
  limitMinutes: 5,
  limitPeriod: 'hour'
});
const focus = base({ id: 'focus', name: 'Focus', sites: ['news.example'], blockDuringFocus: true });
const picked = base({ id: 'picked', name: 'Picked', sites: ['picked.example'] });
await db.saveSettings({ blockSets: [work, video, focus, picked] });

const yt = open(1, 'https://www.youtube.com/watch?v=x');
const reddit = open(2, 'https://www.reddit.com/r/all');
const oldReddit = open(3, 'https://old.reddit.com/');
const news = open(4, 'https://news.example/today');
const pickedTab = open(50, 'https://picked.example/');

await import('../src/background/index.ts');
await fire('runtime.onInstalled');

/* ---------------------------------------------------------- worker path */

await t('nothing is blocked before the period starts', async () => {
  await browse(1); // 08:01
  assert.equal(tabUpdates.length, 0);
});

await t('the allowance is charged while browsing and blocks when spent', async () => {
  await browse(3); // 4 min used
  assert.ok(!isBlocked(yt));
  let res = await send({ type: 'blockStatus' });
  assert.equal(res.sets.video.used, 240);
  await browse(1); // 5 min = the allowance
  assert.ok(isBlocked(yt), 'redirected');
  const p = blockedParams(yt);
  assert.equal(p.get('kind'), 'set');
  assert.equal(p.get('r'), 'limit');
  assert.equal(p.get('n'), 'Video');
  assert.equal(Number(p.get('t')), at(9), 'free again at the top of the hour');
});

await t('going back to a blocked site is stopped on navigation', async () => {
  const before = tabUpdates.length;
  await visit(yt, 'https://youtube.com/feed');
  assert.equal(tabUpdates.length, before + 1);
  assert.ok(isBlocked(yt));
});

await t('the allowance comes back in the next hour', async () => {
  now = at(9, 0);
  await visit(yt, 'https://youtube.com/feed');
  assert.ok(!isBlocked(yt));
  const res = await send({ type: 'blockStatus' });
  assert.equal(res.sets.video.blocked, false);
  assert.equal(res.sets.video.used, 0);
});

await t('a period that begins redirects open tabs, but not the exception', async () => {
  yt.active = false;
  reddit.active = false; // stop charging the allowance
  await browse(1); // 09:01, inside 0900-1700
  assert.ok(isBlocked(reddit));
  assert.equal(blockedParams(reddit).get('r'), 'period');
  assert.equal(Number(blockedParams(reddit).get('t')), at(17));
  assert.ok(!isBlocked(oldReddit), '+old.reddit.com stays open');
});

await t('lockdown blocks at once and cannot be shortened', async () => {
  const res = (await send({ type: 'lockdown', setId: 'video', minutes: 30 })) as LockdownGranted;
  assert.equal(res.until, now + 30 * MIN);
  assert.ok(isBlocked(yt));
  assert.equal(blockedParams(yt).get('r'), 'lockdown');
  const again = (await send({ type: 'lockdown', setId: 'video', minutes: 5 })) as LockdownGranted;
  assert.equal(again.until, res.until, 'a shorter lockdown does not replace a longer one');
  assert.equal((await send({ type: 'lockdown', setId: 'nope', minutes: 5 })).ok, false);
});

await t('starting a pomodoro focus session blocks the focus set; a break frees it', async () => {
  assert.ok(!isBlocked(news));
  await send({ type: 'pomodoro', action: 'start' });
  assert.ok(isBlocked(news));
  assert.equal(blockedParams(news).get('r'), 'focus');
  await send({ type: 'pomodoro', action: 'skip' }); // now on a break
  await visit(news, 'https://news.example/today');
  assert.ok(!isBlocked(news));
});

await t('a set picked when the pomodoro starts blocks only during its focus', async () => {
  await send({ type: 'pomodoro', action: 'reset' });
  assert.ok(!isBlocked(pickedTab), 'not opted in, so the earlier run left it alone');
  await db.saveSettings({ pomoBlockSetIds: ['picked'] });
  await send({ type: 'pomodoro', action: 'start' });
  assert.ok(isBlocked(pickedTab));
  assert.equal(blockedParams(pickedTab).get('r'), 'focus');
  await send({ type: 'pomodoro', action: 'skip' }); // break
  await visit(pickedTab, 'https://picked.example/');
  assert.ok(!isBlocked(pickedTab));
  await send({ type: 'pomodoro', action: 'reset' });
});

/* ------------------------------------------------------ right-click menu */

const click = (menuItemId: string, tab: Pick<FakeTab, 'id' | 'url'>) =>
  fire('contextMenus.onClicked', { menuItemId, pageUrl: tab.url }, tab);

await t('installing registers the block and limit menus on web pages only', async () => {
  const ids = menus.map((m) => m.id);
  for (const id of [
    'block',
    'block:30',
    'block:today',
    'block:always',
    'limit',
    'limit:60',
    'limit:custom',
    'limit:none'
  ]) {
    assert.ok(ids.includes(id), id);
  }
  assert.ok(menus.every((m) => m.documentUrlPatterns!.join() === 'http://*/*,https://*/*'));
  assert.equal(menus.find((m) => m.id === 'block:30')!.parentId, 'block');
});

await t('"Block this site > 1 hour" blocks that site, subdomains included', async () => {
  const wiki = open(5, 'https://en.wikipedia.org/wiki/Butter');
  await click('block:60', wiki);
  assert.ok(isBlocked(wiki));
  assert.equal(blockedParams(wiki).get('r'), 'site');
  assert.equal(Number(blockedParams(wiki).get('t')), now + 60 * MIN);
  assert.match(notes.at(-1)!.title, /Blocked: en\.wikipedia\.org/);
  const res = await send({ type: 'blockStatus' });
  assert.equal(res.siteBlocks['en.wikipedia.org'], now + 60 * MIN);

  // A shorter block afterwards does not shorten it, and it lapses on time.
  await visit(wiki, 'https://en.wikipedia.org/wiki/Butter');
  await click('block:30', wiki);
  assert.equal(
    (await send({ type: 'blockStatus' })).siteBlocks['en.wikipedia.org'],
    now + 60 * MIN
  );
  now += 61 * MIN;
  await visit(wiki, 'https://en.wikipedia.org/wiki/Butter');
  assert.ok(!isBlocked(wiki), 'free again after the hour');
});

await t('"Always" adds the site to a Blocked sites set, created once', async () => {
  const a = open(6, 'https://www.tiktok.com/foryou');
  const b = open(7, 'https://x.com/home');
  await click('block:always', a);
  await click('block:always', b);
  await click('block:always', b);
  const quick = (await db.getSettings()).blockSets.filter((s) => s.id === bs.QUICK_SET_ID);
  assert.equal(quick.length, 1);
  assert.deepEqual(quick[0].sites, ['tiktok.com', 'x.com']);
  assert.equal(quick[0].periods, '0000-2400');
  assert.ok(isBlocked(a) && isBlocked(b));
  assert.equal(blockedParams(a).get('n'), 'Blocked sites');
});

await t('"Set a daily limit" writes, removes, and hands "Custom…" to the dashboard', async () => {
  const shop = open(8, 'https://www.tokopedia.com/cart');
  await click('limit:30', shop);
  assert.equal((await db.getSettings()).limits['tokopedia.com'], 30);
  assert.match(notes.at(-1)!.message, /30 min a day/);
  await click('limit:none', shop);
  assert.equal('tokopedia.com' in (await db.getSettings()).limits, false);
  await click('limit:custom', shop);
  assert.equal(created.at(-1), 'chrome-extension://fake/dashboard.html#sites/tokopedia.com');
});

await t('the menu does nothing on a page that is not a website', async () => {
  const before = notes.length;
  await click('block:60', { id: 9, url: 'chrome://settings/' });
  assert.equal(notes.length, before);
});

await t('a lockdown and a site block made at the same moment both stick', async () => {
  const site = open(10, 'https://www.imdb.com/');
  await Promise.all([
    send({ type: 'lockdown', setId: 'focus', minutes: 20 }),
    click('block:30', site),
    browse(1) // charges allowances meanwhile
  ]);
  const res = await send({ type: 'blockStatus' });
  assert.equal(res.sets.focus.reason, 'lockdown');
  assert.ok(res.siteBlocks['imdb.com'] > now, 'the site block survived');
});

Date.now = realNow;
console.log(`\n${pass} checks passed`);
