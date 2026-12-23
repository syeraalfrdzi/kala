// Exercises the daily-limit path end to end against a fake chrome API:
// warning notification -> block -> snooze -> re-block after snooze expires.
import assert from 'node:assert/strict';
import { MIN, browse, fake, fire, matches, send } from './fake-chrome.ts';
import { report, t } from './harness.ts';

fake.tabs = [{ id: 1, url: 'https://www.youtube.com/watch?v=x', active: true, audible: false }];

const db = await import('../src/lib/db.ts');
await db.saveSettings({
  limits: { 'youtube.com': 10 },
  warnAtPercent: 80,
  blockOnLimit: true,
  idleSeconds: 300
});
await import('../src/background/index.ts');

await t('the idle threshold is set on every worker start, not only on install', async () => {
  // Chrome forgets it when the extension is turned off and on, without an install or startup event.
  await db.getSettings(); // the worker read them first
  assert.equal(fake.idleSeconds, 300);
});

await fire('runtime.onInstalled');

await t('time accumulates while the alarm ticks', async () => {
  await browse(5);
  assert.equal(await db.getTodaySeconds('youtube.com'), 300);
});

await t('warning notification fires at 80% of the limit, once', async () => {
  await browse(3); // 8 of 10 min = 80%
  const warns = fake.notifications.filter((n) => n.title.startsWith('Almost up'));
  assert.equal(warns.length, 1, 'exactly one warning');
  assert.match(warns[0].message, /8 min of your 10 min limit/);
  await browse(1); // 9 min, still under
  assert.equal(
    fake.notifications.filter((n) => n.title.startsWith('Almost up')).length,
    1,
    'the warning does not repeat'
  );
});

await t('tabs are redirected to the block page once the limit is passed', async () => {
  await browse(1); // 10 min = at the limit
  assert.equal(fake.tabUpdates.length, 1, 'one redirect');
  const u = new URL(fake.tabUpdates[0].url);
  assert.match(u.pathname, /blocked\.html$/);
  assert.equal(u.searchParams.get('d'), 'youtube.com');
  assert.equal(u.searchParams.get('l'), '10');
  assert.equal(u.searchParams.get('from'), 'https://www.youtube.com/watch?v=x');
  assert.equal(fake.notifications.filter((n) => n.title.startsWith('Limit reached')).length, 1);
});

await t('www subdomain is caught by the block pattern', async () => {
  assert.ok(
    matches({ url: 'https://www.youtube.com/x' }, ['*://youtube.com/*', '*://*.youtube.com/*'])
  );
  assert.ok(
    !matches({ url: 'https://notyoutube.com/x' }, ['*://youtube.com/*', '*://*.youtube.com/*'])
  );
});

await t('the clock stops while the block page is open', async () => {
  // The redirect above already moved the tab; no manual fix-up needed.
  assert.match(fake.tabs[0].url, /blocked\.html/);
  const before = await db.getTodaySeconds('youtube.com');
  await browse(3);
  assert.equal(await db.getTodaySeconds('youtube.com'), before, 'an extension page is not tracked');
});

await t('snooze suppresses blocking for its window', async () => {
  await send({ type: 'snooze', domain: 'youtube.com', minutes: 5 });
  fake.tabs = [{ id: 1, url: 'https://www.youtube.com/watch?v=x', active: true, audible: false }];
  const redirectsBefore = fake.tabUpdates.length;
  await browse(3); // inside the snooze window
  assert.equal(fake.tabUpdates.length, redirectsBefore, 'no redirect while snoozed');
  assert.ok((await db.getTodaySeconds('youtube.com')) > 600, 'time still gets recorded');
});

await t('blocking resumes once the snooze expires', async () => {
  const redirectsBefore = fake.tabUpdates.length;
  await browse(3); // snooze (5 min) has lapsed
  assert.ok(fake.tabUpdates.length > redirectsBefore, 'redirected again');
});

await t('opening the domain fresh is blocked on navigation, not a minute later', async () => {
  fake.tabUpdates.length = 0;
  const tab = { id: 2, url: 'https://youtube.com/feed', active: true, audible: false };
  fake.tabs = [tab];
  await fire('tabs.onUpdated', 2, { url: tab.url }, tab);
  assert.ok(
    fake.tabUpdates.some((u) => u.url.includes('blocked.html')),
    'blocked immediately'
  );
});

await t('a domain with no limit is never blocked', async () => {
  fake.tabUpdates.length = 0;
  const tab = { id: 3, url: 'https://wikipedia.org/wiki/Time', active: true, audible: false };
  fake.tabs = [tab];
  await fire('tabs.onUpdated', 3, { url: tab.url }, tab);
  await browse(20);
  assert.equal(fake.tabUpdates.length, 0);
  assert.ok((await db.getTodaySeconds('wikipedia.org')) > 0, 'but it is still tracked');
});

await t('events firing together do not count the same slice twice', async () => {
  const before = await db.getTodaySeconds('wikipedia.org');
  fake.now += MIN;
  await Promise.all([
    fire('tabs.onActivated', { tabId: 3 }),
    fire('windows.onFocusChanged', 1),
    fire('alarms.onAlarm', { name: 'dst-flush' })
  ]);
  assert.equal(await db.getTodaySeconds('wikipedia.org'), before + 60);
});

await t('a limit covers its own domain, not its other subdomains', async () => {
  fake.tabUpdates.length = 0;
  const music = { id: 4, url: 'https://music.youtube.com/listen', active: false, audible: false };
  const yt = { id: 5, url: 'https://www.youtube.com/watch?v=y', active: true, audible: false };
  fake.tabs = [music, yt];
  await fire('tabs.onUpdated', 5, { url: yt.url }, yt);
  assert.ok(
    fake.tabUpdates.some((u) => u.id === 5 && u.url.includes('blocked.html')),
    'youtube.com blocked'
  );
  assert.ok(!fake.tabUpdates.some((u) => u.id === 4), 'music.youtube.com stays open');
});

await t('old data is pruned by the flush alarm, at most once a day', async () => {
  const old = fake.now - 40 * 24 * 3600 * 1000;
  const oldSlice = {
    domain: 'old.example',
    path: '',
    seconds: 60,
    startedAt: old,
    endedAt: old + 60000
  };
  await db.addTime(oldSlice);
  await db.saveSettings({ retentionDays: 30 });
  fake.now += MIN;
  await fire('alarms.onAlarm', { name: 'dst-flush' });
  assert.ok(!(await db.getAllRows()).some((r) => r.domain === 'old.example'), 'pruned');
  await db.addTime(oldSlice);
  fake.now += MIN;
  await fire('alarms.onAlarm', { name: 'dst-flush' });
  assert.ok(
    (await db.getAllRows()).some((r) => r.domain === 'old.example'),
    'not again the same day'
  );
});

await t('the ignore list takes ports, exceptions and * like a block set', async () => {
  await db.saveSettings({ excludes: ['localhost:3000'] });
  const tab = { id: 8, url: 'http://localhost:3000/', active: true, audible: false };
  fake.tabs = [tab];
  await fire('tabs.onUpdated', 8, { url: tab.url }, tab);
  await browse(2);
  assert.equal(await db.getTodaySeconds('localhost'), 0);

  await db.saveSettings({ excludes: ['*', '+kept.example'] });
  for (const site of ['other.example', 'kept.example']) {
    tab.url = `https://${site}/`;
    await fire('tabs.onUpdated', 8, { url: tab.url }, tab);
    await browse(2);
  }
  assert.equal(await db.getTodaySeconds('other.example'), 0);
  assert.equal(await db.getTodaySeconds('kept.example'), 120);
  await db.saveSettings({ excludes: [] });
});

/** Titles of the limit notifications about a domain shown since the list was last emptied. */
const limitNotes = (domain: string) =>
  fake.notifications.filter((n) => n.title.endsWith(`: ${domain}`)).map((n) => n.title);

await t('raising a limit the same day brings its notifications back', async () => {
  const tab = { id: 6, url: 'https://raised.example/', active: true, audible: false };
  fake.tabs = [tab];
  fake.notifications.length = 0;
  await db.saveSettings({ limits: { 'raised.example': 10 }, blockOnLimit: false });
  await fire('tabs.onUpdated', 6, { url: tab.url }, tab);
  await browse(12);
  const once = ['Almost up: raised.example', 'Limit reached: raised.example'];
  assert.deepEqual(limitNotes('raised.example'), once);
  await db.saveSettings({ limits: { 'raised.example': 20 } });
  await browse(10);
  assert.deepEqual(limitNotes('raised.example'), [...once, ...once]);
});

await t('time used before midnight does not count against the new day', async () => {
  const tab = { id: 7, url: 'https://night.example/', active: true, audible: false };
  fake.tabs = [tab];
  fake.tabUpdates.length = 0;
  fake.notifications.length = 0;
  await db.saveSettings({ limits: { 'night.example': 10 }, blockOnLimit: true });
  const midnight = new Date(fake.now).setHours(24, 0, 0, 0);
  fake.now = midnight - 9 * MIN - 20_000;
  await fire('tabs.onUpdated', 7, { url: tab.url }, tab);
  await send({ type: 'snooze', domain: 'night.example', minutes: 9.5 }); // until 00:00:10
  await browse(10); // the last of these slices began yesterday and ends 40 seconds into today
  assert.equal(fake.now, midnight + 40_000);
  assert.deepEqual(limitNotes('night.example'), []);
  assert.equal(fake.tabUpdates.length, 0, 'not blocked with nothing used today');
  await browse(10);
  assert.deepEqual(limitNotes('night.example'), [
    'Almost up: night.example',
    'Limit reached: night.example'
  ]);
  assert.equal(fake.tabUpdates.length, 1, 'blocked once the new day is used up');
});

report();
