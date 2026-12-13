// Pomodoro: the pure state machine, then the service worker path end to end
// against a fake chrome API (alarm -> phase rollover -> notification -> log).
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import type { PomodoroAction, ResponseFor } from '../src/lib/messages.ts';
import type { PhaseOrIdle } from '../src/lib/pomodoro.ts';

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

/* -------------------------------------------------------- state machine */

const pomo = await import('../src/lib/pomodoro.ts');
const cfg = pomo.pomodoroConfig({});

await t('defaults are 25 / 5 / 15, long break every 4', async () => {
  assert.deepEqual(cfg, {
    focusMin: 25,
    shortMin: 5,
    longMin: 15,
    longEvery: 4,
    autoStart: false,
    blockSetIds: []
  });
});

await t('nonsense settings are clamped, not trusted', async () => {
  const c = pomo.pomodoroConfig({ pomoFocusMin: 0, pomoShortMin: 'x', pomoLongEvery: 99 });
  assert.equal(c.focusMin, 1);
  assert.equal(c.shortMin, 5);
  assert.equal(c.longEvery, 12);
});

await t('pause freezes the remaining time and resume restores it', async () => {
  let s = pomo.start(pomo.reset(), cfg, 0);
  assert.equal(s.phase, 'focus');
  assert.equal(s.endsAt, 25 * MIN);
  s = pomo.pause(s, 10 * MIN);
  assert.equal(pomo.remainingMs(s, 99 * MIN), 15 * MIN, 'paused time does not move');
  s = pomo.start(s, cfg, 60 * MIN);
  assert.equal(s.endsAt, 75 * MIN);
});

await t('the fourth completed focus session earns the long break', async () => {
  let s = pomo.start(pomo.reset(), cfg, 0);
  const breaks: PhaseOrIdle[] = [];
  for (let i = 0; i < 4; i++) {
    s = pomo.advance(s, cfg, 0).state; // focus -> break
    breaks.push(s.phase);
    s = pomo.advance(s, cfg, 0).state; // break -> focus
  }
  assert.deepEqual(breaks, ['short', 'short', 'short', 'long']);
});

await t('a skipped focus session is not counted', async () => {
  const s = pomo.start(pomo.reset(), cfg, 0);
  const r = pomo.advance(s, cfg, 0, { completed: false });
  assert.equal(r.counted, false);
  assert.equal(r.state.done, 0);
  assert.equal(r.state.phase, 'short');
});

await t('block sets picked at start last the whole run, and reset drops them', async () => {
  const c = pomo.pomodoroConfig({ pomoBlockSetIds: ['a'] });
  let s = pomo.start(pomo.reset(), c, 0);
  assert.deepEqual(s.blockSetIds, ['a']);
  s = pomo.advance(s, { ...c, blockSetIds: [] }, 25 * MIN).state; // a later settings change does not leak in
  assert.deepEqual(s.blockSetIds, ['a'], 'kept through the break');
  s = pomo.advance(s, c, 30 * MIN).state;
  assert.deepEqual(s.blockSetIds, ['a'], 'kept into the next focus');
  assert.deepEqual(pomo.reset().blockSetIds, []);
});

await t('the clock rounds up and pads', async () => {
  assert.equal(pomo.formatClock(25 * MIN), '25:00');
  assert.equal(pomo.formatClock(59001), '01:00');
  assert.equal(pomo.formatClock(0), '00:00');
});

/* ------------------------------------------------------------ fake chrome */

type Listener = (...args: unknown[]) => unknown;
/** A fake chrome event: just enough for `addListener`. */
interface FakeEvent {
  addListener: (fn: Listener) => void;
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

let now = new Date().setHours(10, 0, 0, 0); // today at 10:00, as a timestamp
const realNow = Date.now;
Date.now = () => now;

const sessionStore: Record<string, unknown> = {};
const notifications: FakeNotification[] = [];
const alarms: Record<string, FakeAlarmInfo> = {};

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
    query: async () => [],
    update: async () => {},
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

const send = (action: PomodoroAction) =>
  new Promise<ResponseFor<{ type: 'pomodoro'; action: PomodoroAction }>>((res) =>
    fire('runtime.onMessage', { type: 'pomodoro', action }, {}, res)
  );

/** Jump to the pomodoro alarm's due time and fire it, as Chrome would. */
async function ringAlarm() {
  const alarm = alarms['dst-pomodoro'];
  assert.ok(alarm, 'a pomodoro alarm is scheduled');
  now = alarm.when!;
  await fire('alarms.onAlarm', { name: 'dst-pomodoro' });
}

const db = await import('../src/lib/db.ts');
await import('../src/background/index.ts');
await fire('runtime.onInstalled');
await db.saveSettings({ pomoAutoStart: true }); // the rollover tests below exercise auto-start; it is off by default

/* ---------------------------------------------------------- worker path */

await t('starting schedules an alarm for the end of the focus session', async () => {
  const res = await send('start');
  assert.equal(res.state.phase, 'focus');
  assert.equal(alarms['dst-pomodoro'].when, now + 25 * MIN);
});

await t('pausing cancels the alarm; resuming reschedules it', async () => {
  now += 5 * MIN;
  await send('pause');
  assert.equal(alarms['dst-pomodoro'], undefined);
  now += 30 * MIN; // a long pause
  const res = await send('start');
  assert.equal(res.state.endsAt, now + 20 * MIN);
  // The assert above narrowed this to undefined; resuming has scheduled it again.
  assert.equal((alarms['dst-pomodoro'] as FakeAlarmInfo).when, now + 20 * MIN);
});

await t('the alarm rolls focus into a break, notifies, and logs the session', async () => {
  await ringAlarm();
  const res = await send('get');
  assert.equal(res.state.phase, 'short');
  assert.equal(res.today.count, 1);
  assert.equal(res.today.minutes, 25);
  assert.equal(notifications.at(-1)!.title, 'Focus session done');
  assert.equal(alarms['dst-pomodoro'].when, now + 5 * MIN, 'the break is already running');
});

await t('a missed alarm is caught by the per-minute flush', async () => {
  now += 6 * MIN; // break ended, alarm never fired
  await fire('alarms.onAlarm', { name: 'dst-flush' });
  const res = await send('get');
  assert.equal(res.state.phase, 'focus');
  assert.equal(notifications.at(-1)!.title, 'Break is over');
});

await t('skipping a focus session does not log it', async () => {
  const res = await send('skip');
  assert.equal(res.state.phase, 'short');
  assert.equal(res.today.count, 1);
});

await t('with auto-start off the next phase waits, with no alarm', async () => {
  await db.saveSettings({ pomoAutoStart: false });
  await ringAlarm(); // end of the short break
  const res = await send('get');
  assert.equal(res.state.phase, 'focus');
  assert.equal(res.state.paused, true);
  assert.equal(res.state.remainingMs, 25 * MIN);
  assert.equal(alarms['dst-pomodoro'], undefined);
});

await t('reset returns to idle and clears the alarm', async () => {
  await send('start');
  const res = await send('reset');
  assert.equal(res.state.phase, 'idle');
  assert.equal(alarms['dst-pomodoro'], undefined);
  assert.equal(res.today.count, 1, 'the log is kept');
});

await t('a phase end seen by several callers at once is closed once', async () => {
  await db.saveSettings({ pomoAutoStart: true });
  await send('start');
  const before = (await send('get')).today.count;
  const notesBefore = notifications.length;
  now = alarms['dst-pomodoro'].when!;
  await Promise.all([
    fire('alarms.onAlarm', { name: 'dst-pomodoro' }),
    fire('alarms.onAlarm', { name: 'dst-flush' }),
    send('get')
  ]);
  const res = await send('get');
  assert.equal(res.today.count, before + 1, 'one session logged');
  assert.equal(res.state.phase, 'short', 'the break was not skipped');
  assert.equal(notifications.length - notesBefore, 1, 'one notification');
});

Date.now = realNow;
console.log(`\n${pass} checks passed`);
