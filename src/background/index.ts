// MV3 service worker — the tracking engine.
//
// The Manifest V3 rules of the game: there is no persistent background page.
// Chrome kills the service worker after ~30 seconds without an event, and
// laptop hibernation can kill it instantly. So:
//
//   1. NO setInterval. Every duration is derived from timestamp differences.
//   2. All state lives in chrome.storage.session, not module variables, since
//      module variables die with the worker.
//   3. chrome.alarms wakes the worker every minute to close the slice that is
//      currently open, so a worker death costs at most one minute of data.
//   4. Implausibly long slices (a sleeping laptop) are clamped, not trusted.

import {
  getSettings,
  addTime,
  getTodaySeconds,
  pruneOlderThan,
  addPomodoroSession,
  getPomodoroDay,
  getBlockState,
  updateBlockState,
  saveSettings,
  withLimit
} from '../lib/db.ts';
import type { BlockState, Settings } from '../lib/db.ts';
import * as bsets from '../lib/blocksets.ts';
import type { BlockSet, Evaluation } from '../lib/blocksets.ts';
import * as pomo from '../lib/pomodoro.ts';
import type { PomodoroState } from '../lib/pomodoro.ts';
import { parseUrl, toDomain } from '../lib/url.ts';
import { dateKey, formatDuration } from '../lib/time.ts';
import { MEDIA_TTL_MS } from '../lib/messages.ts';
import type {
  BlockStatus,
  MessageType,
  PomodoroAction,
  PomodoroSnapshot,
  Tracking,
  WorkerMessages,
  WorkerRequest
} from '../lib/messages.ts';

const ALARM_FLUSH = 'dst-flush';
const FLUSH_MINUTES = 1;
const ALARM_POMODORO = 'dst-pomodoro';
/** A slice longer than this is an artefact (dead worker / sleeping laptop). */
const MAX_SEGMENT_MS = 90 * 1000;

/* ------------------------------------------------------------------ state */

/** Everything the worker keeps in chrome.storage.session. */
interface SessionStore {
  tracking: Tracking | null;
  idleState: `${chrome.idle.IdleState}`;
  windowFocused: boolean;
  /** { [tabId]: last heartbeat timestamp } */
  media: Record<string, number>;
  /** { [domain]: snoozed until } */
  snooze: Record<string, number>;
  /** Notifications already shown, keyed by date, domain and limit. */
  warned: Record<string, boolean>;
  pomodoro: PomodoroState;
  lastPrune: string;
}

const S = {
  get: async <K extends keyof SessionStore>(keys: K[]) =>
    (await chrome.storage.session.get(keys)) as Partial<Pick<SessionStore, K>>,
  set: async (obj: Partial<SessionStore>) => chrome.storage.session.set(obj)
};

type WorkerState = Omit<SessionStore, 'pomodoro' | 'lastPrune'>;

async function getState(): Promise<WorkerState> {
  const r = await S.get(['tracking', 'idleState', 'windowFocused', 'media', 'snooze', 'warned']);
  return {
    tracking: r.tracking || null,
    idleState: r.idleState || 'active',
    windowFocused: r.windowFocused !== false,
    media: r.media || {},
    snooze: r.snooze || {},
    warned: r.warned || {}
  };
}

/**
 * A queue that runs one task at a time. Events fire concurrently (a tab
 * switch and a focus change arrive together), and two tasks reading the same
 * state from storage would both act on it. This is only a lock, not state:
 * losing it with the worker is harmless.
 */
function serialQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task, task);
    tail = run.catch(() => {});
    return run;
  };
}
const trackingQueue = serialQueue();
const pomodoroQueue = serialQueue();

/* -------------------------------------------------------- core flush/sync */

/**
 * Close the slice currently in progress and persist it. Returns its domain,
 * or null when there was nothing to save.
 * Only call while holding trackingQueue (from syncLocked).
 */
async function commit(
  now: number,
  tracking: Tracking | null,
  settings: Settings
): Promise<string | null> {
  if (!tracking) return null;

  const elapsed = now - tracking.startedAt;
  // Negative slices (clock moved back) or suspiciously long ones get clamped.
  const trusted = Math.min(Math.max(elapsed, 0), MAX_SEGMENT_MS);
  const seconds = Math.round(trusted / 1000);

  if (seconds >= 1) {
    await addTime({
      domain: tracking.domain,
      path: tracking.path,
      seconds,
      startedAt: tracking.startedAt,
      endedAt: tracking.startedAt + trusted,
      sessionGapSeconds: settings.sessionGapSeconds
    });
    await recordBlockUsage(tracking.domain, seconds, tracking.startedAt, settings);
    return tracking.domain;
  }
  return null;
}

interface Synced {
  /** The settings this sync read, so its caller does not have to again. */
  settings: Settings;
  /** The tabs it sent to the block page; null when it did not check them. */
  redirected: Set<number> | null;
}

/**
 * Recompute what should be tracked right now, then open a fresh slice.
 * Called from every event that could change the answer. Runs one at a time,
 * so a slice is never committed twice; redirecting tabs happens after the
 * queue is released, because a redirect fires events that sync again.
 */
async function sync(): Promise<Synced> {
  const { settings, committed } = await trackingQueue(() => syncLocked(Date.now()));
  if (!committed) return { settings, redirected: null };
  await enforceLimit(committed, settings);
  return { settings, redirected: await enforceBlockSets(settings) };
}

async function syncLocked(now: number) {
  const [settings, state] = await Promise.all([getSettings(), getState()]);
  const committed = await commit(now, state.tracking, settings);
  const target = await resolveTarget(settings, state, now);

  if (!target) {
    await S.set({ tracking: null });
    await chrome.action.setBadgeText({ text: '' });
    return { settings, committed };
  }

  await S.set({ tracking: { ...target, startedAt: now } });

  const todaySeconds = await getTodaySeconds(target.domain);
  await updateBadge(todaySeconds);
  return { settings, committed };
}

/** What deserves counting right now? null means the clock stops. */
async function resolveTarget(
  settings: Settings,
  state: WorkerState,
  now: number
): Promise<Omit<Tracking, 'startedAt'> | null> {
  // A locked screen always stops the clock, whatever is playing.
  if (state.idleState === 'locked') return null;
  if (!state.windowFocused) return null;

  let tab: chrome.tabs.Tab | undefined;
  try {
    [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  } catch {
    return null;
  }
  if (!tab || !tab.url) return null;

  const parsed = parseUrl(tab.url, settings.pathDepth);
  if (!parsed) return null;
  if (bsets.matchSite(parsed.domain, settings.excludes)) return null;

  // The main gap this extension closes: watching a video produces no clicks
  // or scrolling, so other trackers call it idle and stop counting. Here,
  // media that is actually playing counts as active.
  if (state.idleState === 'idle') {
    if (!settings.countMediaAsActive) return null;
    const heartbeat = state.media[String(tab.id)] || 0;
    const mediaFresh = now - heartbeat < MEDIA_TTL_MS;
    if (!mediaFresh && !tab.audible) return null;
  }

  return { ...parsed, tabId: tab.id };
}

async function updateBadge(seconds: number): Promise<void> {
  const minutes = Math.floor((seconds || 0) / 60);
  const text = minutes >= 60 ? `${Math.floor(minutes / 60)}h` : minutes > 0 ? String(minutes) : '';
  try {
    await chrome.action.setBadgeText({ text });
  } catch {
    /* the action may not be ready yet */
  }
}

/* ------------------------------------------------------ limits & blocking */

async function enforceLimit(domain: string, settings: Settings): Promise<void> {
  const limitMinutes = settings.limits[domain];
  if (!limitMinutes) return;

  const state = await getState();
  const snoozedUntil = state.snooze[domain] || 0;
  if (Date.now() < snoozedUntil) return;

  // Read here, not taken from the slice just saved: just after midnight that
  // slice still belongs to yesterday.
  const secondsToday = await getTodaySeconds(domain);
  const limitSeconds = limitMinutes * 60;
  // With the limit in the key, a changed limit gets its own notifications.
  const warnKey = `${dateKey()}|${domain}|${limitMinutes}`;
  const warnThreshold = limitSeconds * (settings.warnAtPercent / 100);

  if (secondsToday >= warnThreshold && secondsToday < limitSeconds && !state.warned[warnKey]) {
    await S.set({ warned: { ...state.warned, [warnKey]: true } });
    notify(
      `Almost up: ${domain}`,
      `${formatDuration(secondsToday, { long: true })} of your ${limitMinutes} min limit today.`
    );
    return;
  }

  if (secondsToday >= limitSeconds) {
    const blockKey = `${warnKey}|blocked`;
    if (!state.warned[blockKey]) {
      await S.set({ warned: { ...state.warned, [blockKey]: true } });
      notify(`Limit reached: ${domain}`, `Your ${limitMinutes} min limit for today is used up.`);
    }
    if (settings.blockOnLimit) {
      await blockTabsFor(domain, secondsToday / 60, limitMinutes);
    }
  }
}

async function blockTabsFor(
  domain: string,
  usedMinutes: number,
  limitMinutes: number
): Promise<void> {
  let tabs: chrome.tabs.Tab[] = [];
  try {
    tabs = await chrome.tabs.query({ url: [`*://${domain}/*`, `*://*.${domain}/*`] });
  } catch {
    return;
  }

  for (const tab of tabs) {
    // A limit covers exactly the domain it was set on (www. aside): other
    // subdomains are tracked, limited and blocked on their own.
    if (parseUrl(tab.url, 0)?.domain !== domain) continue;
    await showBlockPage(tab, {
      d: domain,
      u: String(Math.round(usedMinutes)),
      l: String(limitMinutes)
    });
  }
}

/** Send a tab to the block page. `params` is what public/blocked.js reads. */
async function showBlockPage(tab: chrome.tabs.Tab, params: Record<string, string>): Promise<void> {
  const query = new URLSearchParams({ ...params, from: tab.url || '' });
  try {
    await chrome.tabs.update(tab.id, { url: chrome.runtime.getURL(`blocked.html?${query}`) });
  } catch {
    /* tab already closed */
  }
}

function notify(title: string, message: string): void {
  try {
    chrome.notifications.create({
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/hourglass-128.png'),
      title,
      message,
      priority: 1
    });
  } catch {
    /* notification permission revoked */
  }
}

/* ------------------------------------------------------------- block sets */

// LeechBlock-style blocking. A set of sites is blocked inside its time
// periods, once its allowance is used up, during a lockdown, or while a
// pomodoro focus session runs. The decision is a pure function of the clock
// and a little stored state (lib/blocksets.ts), so the worker only has to ask
// "what is blocked right now?" whenever something could have changed.

interface BlockContext {
  state: BlockState;
  focusUntil: number;
  focusSetIds: string[];
}

async function blockContext(): Promise<BlockContext> {
  const [state, pomodoro] = await Promise.all([getBlockState(), getPomodoro()]);
  const focusUntil = pomodoro.phase === 'focus' && !pomodoro.paused ? pomodoro.endsAt : 0;
  return { state, focusUntil, focusSetIds: pomodoro.blockSetIds || [] };
}

function blockStatus(set: BlockSet, ctx: BlockContext, now: number): BlockStatus {
  const used = bsets.usedSeconds(ctx.state.usage[set.id], set, now);
  // A set picked when the pomodoro started blocks during focus like an opted-in one.
  const picked = ctx.focusSetIds.includes(set.id);
  const status = bsets.evaluate(picked ? { ...set, blockDuringFocus: true } : set, {
    now,
    used,
    focusUntil: ctx.focusUntil,
    lockdownUntil: ctx.state.lockdown[set.id] || 0
  });
  return { ...status, used };
}

/** Charge browsing time to every set whose allowance covers this domain. */
async function recordBlockUsage(
  domain: string,
  seconds: number,
  at: number,
  settings: Settings
): Promise<void> {
  const sets = settings.blockSets.filter(
    (set) => bsets.matchSite(domain, set.sites) && bsets.countsTowardLimit(set, at)
  );
  if (!sets.length) return;
  await updateBlockState((state) => {
    for (const set of sets) {
      state.usage[set.id] = bsets.addUsage(state.usage[set.id], set, seconds, at);
    }
  });
}

/** Something that blocks sites right now: a block set, or a one-off block (no name). */
interface ActiveBlock {
  name: string;
  sites: string[];
  status: Evaluation;
}

/** Everything blocking right now, winners first: one-off blocks (longest first), then sets. */
async function activeBlocks(settings: Settings, now: number): Promise<ActiveBlock[]> {
  const ctx = await blockContext();
  const oneOff = Object.entries(bsets.activeSiteBlocks(ctx.state.siteBlocks, now))
    .sort((a, b) => b[1] - a[1])
    .map(([site, until]): ActiveBlock => ({
      name: '',
      sites: [site],
      status: { blocked: true, reason: 'site', until }
    }));
  const sets = settings.blockSets
    .map((set) => ({ name: set.name, sites: set.sites, status: blockStatus(set, ctx, now) }))
    .filter((b) => b.status.blocked);
  return [...oneOff, ...sets];
}

/** Send the tab to the block page if one of these blocks covers it. */
async function blockTab(tab: chrome.tabs.Tab, blocks: ActiveBlock[]): Promise<boolean> {
  const domain = parseUrl(tab.url, 0)?.domain;
  const hit = domain && blocks.find((b) => bsets.matchSite(domain, b.sites));
  if (!hit) return false;
  await showBlockPage(tab, {
    kind: 'set',
    d: domain,
    n: hit.name,
    r: String(hit.status.reason),
    t: String(hit.status.until)
  });
  return true;
}

/** Redirect every open tab that is blocked right now, and return their ids. */
async function enforceBlockSets(settings: Settings, now = Date.now()): Promise<Set<number>> {
  const redirected = new Set<number>();
  const blocks = await activeBlocks(settings, now);
  if (!blocks.length) return redirected;

  let tabs: chrome.tabs.Tab[] = [];
  try {
    tabs = await chrome.tabs.query({});
  } catch {
    return redirected;
  }
  for (const tab of tabs) {
    if (await blockTab(tab, blocks)) redirected.add(tab.id!);
  }
  return redirected;
}

/* ------------------------------------------------------- right-click menu */

// "Block this site" and "Set daily limit" on any web page. A context menu
// cannot ask for input, so each offers a few fixed choices; "Custom…" opens
// the dashboard on that site's row instead.

type MenuContext = `${chrome.contextMenus.ContextType}`;

const MENU_BLOCK: [string, string][] = [
  ['block:30', 'For 30 minutes'],
  ['block:60', 'For 1 hour'],
  ['block:120', 'For 2 hours'],
  ['block:today', 'For the rest of today'],
  ['block:always', 'Always (add to "Blocked sites")']
];
const MENU_LIMIT: [string, string][] = [
  ['limit:15', '15 minutes a day'],
  ['limit:30', '30 minutes a day'],
  ['limit:60', '1 hour a day'],
  ['limit:120', '2 hours a day'],
  ['limit:custom', 'Custom…'],
  ['limit:none', 'Remove the limit']
];
const MENU_CONTEXTS: [MenuContext, ...MenuContext[]] = [
  'page',
  'frame',
  'selection',
  'link',
  'image',
  'video',
  'audio',
  'editable'
];
const MENU_URLS = ['http://*/*', 'https://*/*'];

function setupContextMenus() {
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(() => {
    const add = (props: chrome.contextMenus.CreateProperties) =>
      chrome.contextMenus.create(
        { contexts: MENU_CONTEXTS, documentUrlPatterns: MENU_URLS, ...props },
        () => void chrome.runtime.lastError
      );
    add({ id: 'block', title: 'Block this site' });
    for (const [id, title] of MENU_BLOCK) add({ id, parentId: 'block', title });
    add({ id: 'limit', title: 'Set a daily limit for this site' });
    for (const [id, title] of MENU_LIMIT) add({ id, parentId: 'limit', title });
  });
}

const clockTime = (ts: number) =>
  new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

async function handleMenuClick(
  info: chrome.contextMenus.OnClickData,
  tab: chrome.tabs.Tab | undefined
): Promise<void> {
  const [kind, arg] = String(info.menuItemId).split(':');
  const parsed = parseUrl(info.pageUrl || tab?.url, 0);
  if (!parsed || !arg) return;
  const domain = parsed.domain;
  const now = Date.now();

  if (kind === 'block' && arg === 'always') {
    const saved = await saveSettings((s) => ({
      blockSets: bsets.addToQuickSet(s.blockSets, domain)
    }));
    await enforceBlockSets(saved, now);
    // The user can turn this set off, schedule it or give it exceptions, so
    // being in it does not always mean being blocked.
    const set = saved.blockSets.find((s) => s.id === bsets.QUICK_SET_ID)!;
    const { blocked } = blockStatus(set, await blockContext(), now);
    if (blocked && bsets.matchSite(domain, set.sites)) {
      notify(
        `Blocked: ${domain}`,
        `Added to the "${set.name}" block set. Edit it on the Blocking tab.`
      );
    } else {
      notify(
        `Not blocked yet: ${domain}`,
        `Added to "${set.name}", but that set does not block it right now. Check the Blocking tab.`
      );
    }
    return;
  }

  if (kind === 'block') {
    const until = arg === 'today' ? bsets.limitWindowEnd(now, 'day') : now + Number(arg) * 60000;
    const state = await updateBlockState((st) => {
      st.siteBlocks = bsets.activeSiteBlocks(st.siteBlocks, now);
      // Like a lockdown: a block can be extended, never shortened.
      st.siteBlocks[domain] = Math.max(st.siteBlocks[domain] || 0, until);
    });
    await enforceBlockSets(await getSettings(), now);
    notify(`Blocked: ${domain}`, `Until ${clockTime(state.siteBlocks[domain])}.`);
    return;
  }

  if (kind === 'limit' && arg === 'custom') {
    try {
      await chrome.tabs.create({
        url: chrome.runtime.getURL(`dashboard.html#sites/${encodeURIComponent(domain)}`)
      });
    } catch {
      /* no window to open it in */
    }
    return;
  }

  if (kind === 'limit') {
    const minutes = arg === 'none' ? null : Number(arg);
    const saved = await saveSettings((s) => ({ limits: withLimit(s.limits, domain, minutes) }));
    if (arg === 'none') {
      notify(`Limit removed: ${domain}`, 'This site no longer has a daily limit.');
    } else {
      notify(
        `Daily limit set: ${domain}`,
        `${formatDuration(Number(arg) * 60, { long: true })} a day.`
      );
      if (tab) await guardNavigation(tab, saved); // already over it? block right away
    }
  }
}

if (chrome.contextMenus) {
  chrome.contextMenus.onClicked.addListener((info, tab) => handleMenuClick(info, tab));
}

/* --------------------------------------------------------------- pomodoro */

// Same rules as the tracker: the phase in progress is an `endsAt` timestamp in
// chrome.storage.session, and a one-shot alarm wakes the worker when it is
// due. The per-minute flush alarm doubles as a safety net for a missed alarm.

async function getPomodoro(): Promise<PomodoroState> {
  const r = await S.get(['pomodoro']);
  return r.pomodoro || pomo.reset();
}

async function setPomodoro(state: PomodoroState): Promise<void> {
  await S.set({ pomodoro: state });
  try {
    if (pomo.isRunning(state)) {
      await chrome.alarms.create(ALARM_POMODORO, { when: state.endsAt });
    } else {
      await chrome.alarms.clear(ALARM_POMODORO);
    }
  } catch {
    /* alarms unavailable */
  }
}

async function pomodoroSnapshot(state: PomodoroState): Promise<PomodoroSnapshot> {
  const settings = await getSettings();
  return {
    state,
    config: pomo.pomodoroConfig(settings),
    blockSets: settings.blockSets
      .filter((set) => set.enabled)
      .map(({ id, name }) => ({ id, name })),
    today: await getPomodoroDay(),
    now: Date.now()
  };
}

/**
 * Close a phase that has run out and announce the next one. Three callers
 * can arrive at once (the phase alarm, the flush alarm, the popup), so ticks
 * and actions run one at a time; otherwise each would close the same phase.
 */
function pomodoroTick(): Promise<PomodoroState> {
  return pomodoroQueue(() => pomodoroTickLocked(Date.now()));
}

function pomodoroAction(action: PomodoroAction): Promise<PomodoroState> {
  return pomodoroQueue(() => pomodoroActionLocked(action, Date.now()));
}

async function pomodoroTickLocked(now: number): Promise<PomodoroState> {
  const state = await getPomodoro();
  if (!pomo.isDue(state, now)) return state;

  const settings = await getSettings();
  const cfg = pomo.pomodoroConfig(settings);
  const next = pomo.advance(state, cfg, now, { completed: true, running: cfg.autoStart });
  const wasFocus = state.phase === 'focus';
  if (wasFocus) {
    // Credit the session to the day it started in, not the day it ended in.
    await addPomodoroSession(
      Math.round(state.totalMs / 60000),
      dateKey(state.endsAt - state.totalMs)
    );
  }
  await setPomodoro(next);
  await enforceBlockSets(settings, now);

  const minutes = Math.round(next.totalMs / 60000);
  const verb = cfg.autoStart ? 'has started' : 'is ready when you are';
  if (wasFocus) {
    notify(
      'Focus session done',
      `A ${minutes} min ${next.phase === 'long' ? 'long ' : ''}break ${verb}.`
    );
  } else {
    notify('Break is over', `A ${minutes} min focus session ${verb}.`);
  }
  return next;
}

async function pomodoroActionLocked(action: PomodoroAction, now: number): Promise<PomodoroState> {
  // Settle a phase that expired while the worker was asleep before acting.
  let state = await pomodoroTickLocked(now);
  const settings = await getSettings();
  const cfg = pomo.pomodoroConfig(settings);

  switch (action) {
    case 'start':
      state = pomo.start(state, cfg, now);
      break;
    case 'pause':
      state = pomo.pause(state, now);
      break;
    case 'skip':
      state = pomo.advance(state, cfg, now, { completed: false, running: true });
      break;
    case 'reset':
      state = pomo.reset();
      break;
    default:
      return state; // 'get'
  }
  await setPomodoro(state);
  await enforceBlockSets(settings, now); // a focus session may have just begun
  return state;
}

/* ----------------------------------------------------------------- events */

chrome.runtime.onInstalled.addListener(async () => {
  setupContextMenus();
  await bootstrap();
});

chrome.runtime.onStartup.addListener(async () => {
  // Leftover state from the previous browser session cannot be trusted.
  await S.set({ tracking: null, media: {}, warned: {} });
  await bootstrap();
});

/**
 * "Delete old data automatically", at most once a day. The date of the last
 * prune sits in session storage, so a restarted worker does not prune again.
 */
async function pruneDaily(settings: Settings): Promise<void> {
  if (!settings.retentionDays) return;
  const today = dateKey();
  const { lastPrune } = await S.get(['lastPrune']);
  if (lastPrune === today) return;
  await S.set({ lastPrune: today });
  await pruneOlderThan(settings.retentionDays);
}

const applyIdleThreshold = (settings: Settings) =>
  chrome.idle.setDetectionInterval(Math.max(15, settings.idleSeconds));

async function bootstrap(): Promise<void> {
  await pruneDaily(await getSettings());
  await chrome.alarms.create(ALARM_FLUSH, { periodInMinutes: FLUSH_MINUTES });
  try {
    const win = await chrome.windows.getLastFocused();
    await S.set({ windowFocused: !!win?.focused });
  } catch {
    /* no window yet */
  }
  await sync();
}

// The alarm is the safety net: it wakes the worker every minute, closes the
// open slice and reopens it. This is what keeps a two-hour viewing session
// recorded even though the worker was killed many times along the way.
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_POMODORO) {
    await pomodoroTick();
    return;
  }
  if (alarm.name !== ALARM_FLUSH) return;
  const { settings, redirected } = await sync();
  await pomodoroTick();
  await pruneDaily(settings);
  // A blocked period can begin while nothing is being tracked.
  if (!redirected) await enforceBlockSets(settings);
});

chrome.tabs.onActivated.addListener(() => sync());

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.url) {
    const { settings, redirected } = await sync();
    // Already on its way to the block page: a second redirect would load it twice.
    if (!redirected?.has(tabId)) await guardNavigation(tab, settings);
    return;
  }
  // An audible-state change alters the answer to "is this active?".
  if (changeInfo.audible !== undefined && tab.active) await sync();
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const { media, tracking } = await getState();
  if (media[String(tabId)]) {
    delete media[String(tabId)];
    await S.set({ media });
  }
  if (tracking?.tabId === tabId) await sync();
});

chrome.windows.onFocusChanged.addListener(async (windowId) => {
  await S.set({ windowFocused: windowId !== chrome.windows.WINDOW_ID_NONE });
  await sync();
});

chrome.idle.onStateChanged.addListener(async (newState) => {
  await S.set({ idleState: newState });
  await sync();
});

/** Block immediately when the user opens a domain already past its limit. */
async function guardNavigation(tab: chrome.tabs.Tab, settings: Settings): Promise<void> {
  const parsed = parseUrl(tab.url, 0);
  if (!parsed) return;

  if (await blockTab(tab, await activeBlocks(settings, Date.now()))) return;

  if (!settings.blockOnLimit) return;
  const limitMinutes = settings.limits[parsed.domain];
  if (!limitMinutes) return;

  const { snooze } = await getState();
  if (Date.now() < (snooze[parsed.domain] || 0)) return;

  const used = await getTodaySeconds(parsed.domain);
  if (used >= limitMinutes * 60) {
    await blockTabsFor(parsed.domain, used / 60, limitMinutes);
  }
}

/* ------------------------------------------------------------ UI messages */

/** One handler per message; the compiler checks each reply against lib/messages.ts. */
const handlers: {
  [K in MessageType]: (
    msg: WorkerMessages[K]['request'],
    sender: chrome.runtime.MessageSender
  ) => Promise<WorkerMessages[K]['response']>;
} = {
  async heartbeat(msg, sender) {
    // From the content script: media is playing in this tab.
    const tabId = sender.tab?.id;
    if (tabId == null) return { ok: false };
    const { media, idleState, tracking } = await getState();
    const key = String(tabId);
    if (msg.mediaPlaying) {
      media[key] = Date.now();
      await S.set({ media });
      // If the clock stopped on idle while a video was in fact playing,
      // start it again right now.
      if (idleState === 'idle' && !tracking) await sync();
    } else if (media[key]) {
      delete media[key];
      await S.set({ media });
    }
    return { ok: true };
  },
  async getCurrent() {
    const { tracking } = await getState();
    const todaySeconds = tracking ? await getTodaySeconds(tracking.domain) : 0;
    const liveSeconds = tracking ? Math.round((Date.now() - tracking.startedAt) / 1000) : 0;
    return { tracking, todaySeconds: todaySeconds + liveSeconds, liveSeconds };
  },
  async snooze(msg) {
    const domain = toDomain(msg.domain);
    const { snooze } = await getState();
    snooze[domain] = Date.now() + (msg.minutes || 5) * 60 * 1000;
    await S.set({ snooze });
    return { ok: true };
  },
  async pomodoro(msg) {
    const state = await pomodoroAction(msg.action);
    return { ok: true, ...(await pomodoroSnapshot(state)) };
  },
  async blockStatus() {
    const settings = await getSettings();
    const ctx = await blockContext();
    const now = Date.now();
    const sets: Record<string, BlockStatus> = {};
    for (const set of settings.blockSets) sets[set.id] = blockStatus(set, ctx, now);
    const siteBlocks = bsets.activeSiteBlocks(ctx.state.siteBlocks, now);
    return { ok: true, now, sets, siteBlocks };
  },
  async lockdown(msg) {
    const minutes = Math.min(1440, Math.max(1, Math.round(Number(msg.minutes) || 0)));
    const settings = await getSettings();
    if (!settings.blockSets.some((set) => set.id === msg.setId)) {
      return { ok: false, error: 'unknown block set' };
    }
    const state = await updateBlockState((st) => {
      // A lockdown can be extended but never shortened.
      st.lockdown[msg.setId] = Math.max(st.lockdown[msg.setId] || 0, Date.now() + minutes * 60000);
    });
    await enforceBlockSets(settings);
    return { ok: true, until: state.lockdown[msg.setId] };
  },
  async settingsChanged() {
    const settings = await getSettings();
    applyIdleThreshold(settings);
    if (settings.retentionDays) await pruneOlderThan(settings.retentionDays);
    const synced = await sync();
    if (!synced.redirected) await enforceBlockSets(synced.settings);
    return { ok: true };
  },
  async flushNow() {
    await sync();
    return { ok: true };
  }
};

chrome.runtime.onMessage.addListener((msg: WorkerRequest, sender, sendResponse) => {
  // Each handler above is tied to its own message type; only this lookup has to widen it.
  const handle = handlers[msg?.type] as
    ((msg: WorkerRequest, sender: chrome.runtime.MessageSender) => Promise<unknown>) | undefined;
  if (handle) handle(msg, sender).then(sendResponse);
  else sendResponse({ ok: false, error: 'unknown message' });
  return true; // response is sent asynchronously
});

// The badge colour never changes, so once per worker start is enough.
chrome.action.setBadgeBackgroundColor({ color: '#225bff' }).catch(() => {});

// Chrome drops the idle threshold when the extension is turned off, and turning
// it on again fires neither onInstalled nor onStartup.
getSettings().then(applyIdleThreshold);

// Make sure the alarm exists even when Chrome has just restarted the worker.
chrome.alarms.get(ALARM_FLUSH).then((a) => {
  if (!a) chrome.alarms.create(ALARM_FLUSH, { periodInMinutes: FLUSH_MINUTES });
});
