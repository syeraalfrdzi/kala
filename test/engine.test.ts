// Core logic tests without a browser: fake-indexeddb stands in for the real one.
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import type { DayRow } from '../src/lib/db.ts';
import { report, t } from './harness.ts';

const { parseUrl, toHost } = await import('../src/lib/url.ts');
const { dateKey, lastNDates, formatDuration } = await import('../src/lib/time.ts');
const db = await import('../src/lib/db.ts');

console.log('url.js');
await t('strips www and keeps a one-level path', () => {
  assert.deepEqual(parseUrl('https://www.youtube.com/watch?v=abc', 1), {
    domain: 'youtube.com',
    path: '/watch'
  });
});
await t('pathDepth 2 keeps two segments', () => {
  assert.equal(parseUrl('https://github.com/user/repo/issues/9', 2)!.path, '/user/repo');
});
await t('pathDepth 0 keeps the domain only', () => {
  assert.equal(parseUrl('https://github.com/user/repo', 0)!.path, '');
});
await t('query strings are never stored', () => {
  assert.equal(parseUrl('https://x.com/home?token=rahasia&id=7', 1)!.path, '/home');
});
await t('browser-internal pages are skipped', () => {
  assert.equal(parseUrl('chrome://extensions'), null);
  assert.equal(parseUrl('about:blank'), null);
  assert.equal(parseUrl(''), null);
  assert.equal(parseUrl('bukan-url'), null);
});
await t('a typed site becomes the domain its pages are tracked under', () => {
  for (const site of ['localhost:3000', 'WWW.München.de', 'example.com', '127.0.0.1:8080']) {
    assert.equal(toHost(site), parseUrl(`http://${site}/x`)!.domain);
  }
  assert.equal(toHost('WWW.München.de'), 'xn--mnchen-3ya.de');
  assert.equal(toHost('not:a:host'), 'not:a:host', 'kept as it is');
});

console.log('time.js');
await t('compact duration formatting', () => {
  assert.equal(formatDuration(3725), '1h 2m');
  assert.equal(formatDuration(75), '1m 15s');
  assert.equal(formatDuration(0), '0s');
  assert.equal(formatDuration(3000), '50m');
  assert.equal(formatDuration(480, { long: true }), '8 min');
  assert.equal(formatDuration(495, { long: true }), '8 min 15 sec');
  assert.equal(formatDuration(3600, { long: true }), '1 hr');
});
await t('lastNDates returns n consecutive dates', () => {
  const d = lastNDates(7);
  assert.equal(d.length, 7);
  assert.equal(d[6], dateKey());
  assert.ok(d[0] < d[6]);
});

console.log('db.js — accumulation & sessions');
const today = dateKey();
const base = new Date();
base.setHours(10, 0, 0, 0);
const T = base.getTime();

await t('back-to-back slices stay one session', async () => {
  await db.addTime({
    domain: 'youtube.com',
    path: '/watch',
    seconds: 60,
    startedAt: T,
    endedAt: T + 60000,
    sessionGapSeconds: 30
  });
  await db.addTime({
    domain: 'youtube.com',
    path: '/watch',
    seconds: 60,
    startedAt: T + 60000,
    endedAt: T + 120000,
    sessionGapSeconds: 30
  });
  const rows = await db.getByDateRange(today, today);
  const dom = rows.find((r) => r.level === 'domain' && r.domain === 'youtube.com')!;
  assert.equal(dom.seconds, 120, 'seconds add up');
  assert.equal(dom.sessions, 1, 'no gap means still one session');
});

await t('a long gap starts a new session', async () => {
  const later = T + 10 * 60 * 1000;
  await db.addTime({
    domain: 'youtube.com',
    path: '/watch',
    seconds: 30,
    startedAt: later,
    endedAt: later + 30000,
    sessionGapSeconds: 30
  });
  const rows = await db.getByDateRange(today, today);
  const dom = rows.find((r) => r.level === 'domain' && r.domain === 'youtube.com')!;
  assert.equal(dom.sessions, 2, 'an 8-minute gap means a second session');
  assert.equal(dom.seconds, 150);
});

await t('domain rows and path rows are stored separately', async () => {
  await db.addTime({
    domain: 'youtube.com',
    path: '/shorts',
    seconds: 45,
    startedAt: T + 20 * 60000,
    endedAt: T + 20 * 60000 + 45000
  });
  const rows = await db.getByDateRange(today, today);
  const paths = rows.filter((r) => r.level === 'path' && r.domain === 'youtube.com');
  assert.deepEqual(paths.map((p) => p.path).sort(), ['/shorts', '/watch']);
  const dom = rows.find((r) => r.level === 'domain')!;
  assert.equal(dom.seconds, 195, 'the domain total equals the sum of its paths');
});

await t('the hourly distribution lands in the right slot', async () => {
  const rows = await db.getByDateRange(today, today);
  const dom = rows.find((r) => r.level === 'domain')!;
  assert.equal(dom.byHour[10], 195, 'all of it recorded in hour 10');
  assert.equal(
    dom.byHour.reduce((a, b) => a + b, 0),
    dom.seconds
  );
});

await t('getTodaySeconds backs the limit check', async () => {
  assert.equal(await db.getTodaySeconds('youtube.com'), 195);
  assert.equal(await db.getTodaySeconds('no-such-site.com'), 0);
});

console.log('db.js — data control');
await t('export then merge-import doubles the numbers', async () => {
  const payload = await db.exportAll();
  assert.equal(payload.format, 'domain-screen-time/v1');
  await db.importAll(payload, 'merge');
  assert.equal(await db.getTodaySeconds('youtube.com'), 390);
});

await t('replace-import wipes what was there', async () => {
  const snapshot = { format: 'domain-screen-time/v1', rows: [], settings: null };
  await db.importAll(snapshot, 'replace');
  assert.equal(await db.getTodaySeconds('youtube.com'), 0);
});

await t('a foreign file is rejected', async () => {
  await assert.rejects(() => db.importAll({ foo: 1 }), /Unrecognised/);
});

const exportFile = (rows: unknown[]) => ({ format: 'domain-screen-time/v1', rows });
const importRow = (domain: string, firstAt: number): DayRow => ({
  id: `2020-01-01|${domain}`,
  date: '2020-01-01',
  level: 'domain',
  domain,
  path: '',
  seconds: 10,
  sessions: 1,
  byHour: new Array(24).fill(0),
  firstAt,
  lastEndAt: 0
});

await t('merge keeps the earliest firstAt, and 0 when neither side has one', async () => {
  await db.importAll(exportFile([importRow('a.test', 0), importRow('b.test', 500)]), 'merge');
  await db.importAll(exportFile([importRow('a.test', 0), importRow('b.test', 0)]), 'merge');
  const rows = await db.getByDateRange('2020-01-01', '2020-01-01');
  assert.equal(rows.find((r) => r.domain === 'a.test')!.firstAt, 0, 'not Infinity');
  assert.equal(rows.find((r) => r.domain === 'b.test')!.firstAt, 500);
  assert.equal(rows.find((r) => r.domain === 'b.test')!.seconds, 20, 'still merged');
});

await t('imported rows without a date or domain are skipped', async () => {
  const n = await db.importAll(
    exportFile([{ id: 'junk' }, { id: 'x|y', date: 5, domain: 'y' }]),
    'merge'
  );
  assert.equal(n, 0);
  const rows = await db.getAllRows();
  assert.ok(!rows.some((r) => r.id === 'junk' || r.id === 'x|y'));
});

await t('replace-import skips broken rows and keeps the rest', async () => {
  const broken = { ...importRow('broken.test', 0), id: true };
  const n = await db.importAll(exportFile([broken, importRow('good.test', 0)]), 'replace');
  assert.equal(n, 1);
  assert.deepEqual(
    (await db.getAllRows()).map((r) => r.domain),
    ['good.test']
  );
});

await t('replace-import of a file without one usable row changes nothing', async () => {
  const before = await db.getAllRows();
  await assert.rejects(() => db.importAll(exportFile([{ id: 'junk' }]), 'replace'), /No usable/);
  assert.deepEqual(await db.getAllRows(), before);
});

await t('concurrent block-state updates keep both changes', async () => {
  await Promise.all([
    db.updateBlockState((s) => {
      s.lockdown.work = 111;
    }),
    db.updateBlockState((s) => {
      s.siteBlocks['x.com'] = 222;
    }),
    db.updateBlockState((s) => {
      s.usage.video = { start: 0, seconds: 60 };
    })
  ]);
  const s = await db.getBlockState();
  assert.equal(s.lockdown.work, 111);
  assert.equal(s.siteBlocks['x.com'], 222);
  assert.equal(s.usage.video.seconds, 60);
});

await t('deleting a domain clears its domain and path rows', async () => {
  await db.addTime({
    domain: 'reddit.com',
    path: '/r',
    seconds: 10,
    startedAt: T,
    endedAt: T + 10000
  });
  await db.addTime({
    domain: 'wikipedia.org',
    path: '/wiki',
    seconds: 10,
    startedAt: T,
    endedAt: T + 10000
  });
  const removed = await db.deleteDomain('reddit.com');
  assert.equal(removed, 2, 'domain row + path row');
  const rows = await db.getAllRows();
  assert.ok(!rows.some((r) => r.domain === 'reddit.com'));
  assert.ok(
    rows.some((r) => r.domain === 'wikipedia.org'),
    'other domains are untouched'
  );
});

await t('settings have defaults and can be patched', async () => {
  const s0 = await db.getSettings();
  assert.equal(s0.countMediaAsActive, true);
  assert.equal(s0.pathDepth, 1);
  const s1 = await db.saveSettings({ limits: { 'youtube.com': 45 } });
  assert.equal(s1.limits['youtube.com'], 45);
  assert.equal((await db.getSettings()).idleSeconds, 60, 'other values survive the patch');
});

await t('two settings changes made at the same moment both stick', async () => {
  const ignore = (site: string) => db.saveSettings((s) => ({ excludes: [...s.excludes, site] }));
  await Promise.all([ignore('a.com'), ignore('b.com'), db.saveSettings({ idleSeconds: 90 })]);
  const { excludes, idleSeconds } = await db.getSettings();
  assert.deepEqual([excludes, idleSeconds], [['a.com', 'b.com'], 90]);
});

await t('a null setting from an edited export counts as not set', async () => {
  await db.saveSettings(JSON.parse('{"blockSets": null, "limits": null}'));
  const { blockSets, limits } = await db.getSettings();
  assert.deepEqual([blockSets, limits], [[], {}]);
});

report();
