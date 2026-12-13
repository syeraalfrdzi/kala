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
  DEFAULT_SETTINGS,
  addPomodoroSession,
  getPomodoroDay,
  getBlockState,
  updateBlockState,
  saveSettings
} from '../lib/db.ts';
import type { BlockState, Settings } from '../lib/db.ts';
import * as bsets from '../lib/blocksets.ts';
import type { BlockSet, Evaluation } from '../lib/blocksets.ts';
import * as pomo from '../lib/pomodoro.ts';
import type { PomodoroState } from '../lib/pomodoro.ts';
import { parseUrl, isExcluded, toDomain } from '../lib/url.ts';
import { dateKey, formatDuration } from '../lib/time.ts';
import type {
  BlockStatus,
  PomodoroAction,
  PomodoroSnapshot,
  Tracking,
  WorkerRequest
} from '../lib/messages.ts';

const ALARM_FLUSH = 'dst-flush';
const FLUSH_MINUTES = 1;
const ALARM_POMODORO = 'dst-pomodoro';
/** A slice longer than this is an artefact (dead worker / sleeping laptop). */
const MAX_SEGMENT_MS = 90 * 1000;
/** A media signal is considered stale after this. */
const MEDIA_TTL_MS = 30 * 1000;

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
  /** Notifications already shown, keyed by date and domain. */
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
 * Close the slice currently in progress and persist it.
 * Only call while holding trackingQueue (from syncLocked).
 */
interface Committed {
  domain: string;
  domainSeconds: number;
  settings: Settings;
}

async function commit(now: number): Promise<Committed | null> {
  const { tracking } = await getState();
  if (!tracking) return null;

  const elapsed = now - tracking.startedAt;
  // Negative slices (clock moved back) or suspiciously long ones get clamped.
  const trusted = Math.min(Math.max(elapsed, 0), MAX_SEGMENT_MS);
  const seconds = Math.round(trusted / 1000);

  if (seconds >= 1) {
    const settings = await getSettings();
    const result = await addTime({
      domain: tracking.domain,
      path: tracking.path,
      seconds,
      startedAt: tracking.startedAt,
      endedAt: tracking.startedAt + trusted,
      sessionGapSeconds: settings.sessionGapSeconds
    });
    await recordBlockUsage(tracking.domain, seconds, tracking.startedAt, settings);
    return { domain: tracking.domain, domainSeconds: result.domainSeconds, settings };
  }
  return null;
}

/**
 * Recompute what should be tracked right now, then open a fresh slice.
 * Called from every event that could change the answer. Runs one at a time,
 * so a slice is never committed twice; redirecting tabs happens after the
 * queue is released, because a redirect fires events that sync again.
 */
async function sync(now?: number): Promise<void> {
  const committed = await trackingQueue(() => syncLocked(now ?? Date.now()));
  if (!committed) return;
  await enforceLimit(committed.domain, committed.domainSeconds, committed.settings);
  await enforceBlockSets(now ?? Date.now());
}

async function syncLocked(now: number): Promise<Committed | null> {
  const committed = await commit(now);

  const settings = await getSettings();
  const state = await getState();
  const target = await resolveTarget(settings, state, now);

  if (!target) {
    await S.set({ tracking: null });
    await chrome.action.setBadgeText({ text: '' });
    return committed;
  }

  await S.set({
    tracking: {
      domain: target.domain,
      path: target.path,
      tabId: target.tabId,
      startedAt: now
    }
  });

  const todaySeconds = await getTodaySeconds(target.domain);
  await updateBadge(todaySeconds);
  return committed;
}

/** What deserves counting right now? null means the clock stops. */
async function resolveTarget(
  settings: Settings,
  state: WorkerState,
  now: number
): Promise<{ domain: string; path: string; tabId: number | undefined } | null> {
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
  if (isExcluded(parsed.domain, settings.excludes)) return null;

  // The main gap this extension closes: watching a video produces no clicks
  // or scrolling, so other trackers call it idle and stop counting. Here,
  // media that is actually playing counts as active.
  if (state.idleState === 'idle') {
    if (!settings.countMediaAsActive) return null;
    const heartbeat = state.media[String(tab.id)] || 0;
    const mediaFresh = now - heartbeat < MEDIA_TTL_MS;
    if (!mediaFresh && !tab.audible) return null;
  }

  return { domain: parsed.domain, path: settings.pathDepth > 0 ? parsed.path : '', tabId: tab.id };
}

async function updateBadge(seconds: number): Promise<void> {
  const minutes = Math.floor((seconds || 0) / 60);
  const text = minutes >= 60 ? `${Math.floor(minutes / 60)}h` : minutes > 0 ? String(minutes) : '';
  try {
    await chrome.action.setBadgeText({ text });
    await chrome.action.setBadgeBackgroundColor({ color: '#225bff' });
  } catch {
    /* the action may not be ready yet */
  }
}

/* ------------------------------------------------------ limits & blocking */

async function enforceLimit(
  domain: string,
  secondsToday: number,
  settings: Settings
): Promise<void> {
  const limitMinutes = settings.limits?.[domain];
  if (!limitMinutes) return;

  const state = await getState();
  const snoozedUntil = state.snooze[domain] || 0;
  if (Date.now() < snoozedUntil) return;

  const limitSeconds = limitMinutes * 60;
  const today = dateKey();
  const warnKey = `${today}|${domain}`;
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
    const blockKey = `${today}|${domain}|blocked`;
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
    const target = chrome.runtime.getURL(
      `blocked.html?d=${encodeURIComponent(domain)}` +
        `&u=${Math.round(usedMinutes)}&l=${limitMinutes}` +
        `&from=${encodeURIComponent(tab.url || '')}`
    );
    try {
      await chrome.tabs.update(tab.id, { url: target });
    } catch {
      /* tab already closed */
    }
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
  const sets = (settings.blockSets || []).filter(
    (set) => bsets.matchSite(domain, set.sites) && bsets.countsTowardLimit(set, at)
  );
  if (!sets.length) return;
  await updateBlockState((state) => {
    for (const set of sets) {
      state.usage[set.id] = bsets.addUsage(state.usage[set.id], set, seconds, at);
    }
  });
}

/** What is blocking a domain: a block set, or a one-off block (no name). */
interface BlockHit {
  set: Pick<BlockSet, 'name'>;
  status: Evaluation;
}

function blockPageUrl(
  domain: string,
  set: BlockHit['set'],
  status: Evaluation,
  from: string | undefined
): string {
  return chrome.runtime.getURL(
    `blocked.html?kind=set&d=${encodeURIComponent(domain)}` +
      `&n=${encodeURIComponent(set.name)}&r=${status.reason}&t=${status.until}` +
      `&from=${encodeURIComponent(from || '')}`
  );
}

/** A one-off block on this domain, shaped like a blocking set. */
function quickBlockFor(domain: string, ctx: BlockContext, now: number): BlockHit | null {
  const hit = bsets.siteBlockFor(domain, ctx.state.siteBlocks, now);
  if (!hit) return null;
  return { set: { name: '' }, status: { blocked: true, reason: 'site', until: hit.until } };
}

/** Whatever is currently blocking this domain, with its status. */
async function blockingSetFor(
  domain: string,
  settings: Settings,
  now: number
): Promise<BlockHit | null> {
  const ctx = await blockContext();
  const quick = quickBlockFor(domain, ctx, now);
  if (quick) return quick;
  const sets = (settings.blockSets || []).filter((set) => bsets.matchSite(domain, set.sites));
  for (const set of sets) {
    const status = blockStatus(set, ctx, now);
    if (status.blocked) return { set, status };
  }
  return null;
}

/** Redirect every open tab that a block set currently forbids. */
async function enforceBlockSets(now: number = Date.now()): Promise<void> {
  const settings = await getSettings();
  const sets = settings.blockSets || [];
  const ctx = await blockContext();
  const hasQuick = Object.values(ctx.state.siteBlocks).some((until) => until > now);
  if (!sets.length && !hasQuick) return;

  const blocking = sets
    .map((set) => ({ set, status: blockStatus(set, ctx, now) }))
    .filter((b) => b.status.blocked);
  if (!blocking.length && !hasQuick) return;

  let tabs: chrome.tabs.Tab[] = [];
  try {
    tabs = await chrome.tabs.query({});
  } catch {
    return;
  }

  for (const tab of tabs) {
    const parsed = parseUrl(tab.url, 0);
    if (!parsed) continue;
    const hit: BlockHit | undefined =
      quickBlockFor(parsed.domain, ctx, now) ||
      blocking.find((b) => bsets.matchSite(parsed.domain, b.set.sites));
    if (!hit) continue;
    try {
      await chrome.tabs.update(tab.id, {
        url: blockPageUrl(parsed.domain, hit.set, hit.status, tab.url)
      });
    } catch {
      /* tab already closed */
    }
  }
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
    const settings = await getSettings();
    await saveSettings({ blockSets: bsets.addToQuickSet(settings.blockSets, domain) });
    await enforceBlockSets(now);
    notify(
      `Blocked: ${domain}`,
      'Added to the "Blocked sites" block set. Edit it on the Blocking tab.'
    );
    return;
  }

  if (kind === 'block') {
    const until = arg === 'today' ? bsets.limitWindowEnd(now, 'day') : now + Number(arg) * 60000;
    const state = await updateBlockState((st) => {
      st.siteBlocks = bsets.activeSiteBlocks(st.siteBlocks, now);
      // Like a lockdown: a block can be extended, never shortened.
      st.siteBlocks[domain] = Math.max(st.siteBlocks[domain] || 0, until);
    });
    await enforceBlockSets(now);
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
    const settings = await getSettings();
    const limits = { ...settings.limits };
    if (arg === 'none') delete limits[domain];
    else limits[domain] = Number(arg);
    await saveSettings({ limits });
    if (arg === 'none') {
      notify(`Limit removed: ${domain}`, 'This site no longer has a daily limit.');
    } else {
      notify(
        `Daily limit set: ${domain}`,
        `${formatDuration(Number(arg) * 60, { long: true })} a day.`
      );
      if (tab) await guardNavigation(tab); // already over it? block right away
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

async function setPomodoro(state: PomodoroState): Promise<PomodoroState> {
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
  return state;
}

async function pomodoroSnapshot(state: PomodoroState): Promise<PomodoroSnapshot> {
  const settings = await getSettings();
  return {
    state,
    config: pomo.pomodoroConfig(settings),
    blockSets: (settings.blockSets || [])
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
function pomodoroTick(now?: number): Promise<PomodoroState> {
  return pomodoroQueue(() => pomodoroTickLocked(now ?? Date.now()));
}

function pomodoroAction(action: PomodoroAction, now?: number): Promise<PomodoroState> {
  return pomodoroQueue(() => pomodoroActionLocked(action, now ?? Date.now()));
}

async function pomodoroTickLocked(now: number): Promise<PomodoroState> {
  const state = await getPomodoro();
  if (!pomo.isDue(state, now)) return state;

  const cfg = pomo.pomodoroConfig(await getSettings());
  const result = pomo.advance(state, cfg, now, { completed: true, running: cfg.autoStart });
  if (result.counted) {
    // Credit the session to the day it started in, not the day it ended in.
    await addPomodoroSession(
      Math.round(state.totalMs / 60000),
      dateKey(state.endsAt - state.totalMs)
    );
  }
  await setPomodoro(result.state);
  await enforceBlockSets(now);

  const next = result.state;
  const minutes = Math.round(next.totalMs / 60000);
  const verb = cfg.autoStart ? 'has started' : 'is ready when you are';
  if (result.finished === 'focus') {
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
  const cfg = pomo.pomodoroConfig(await getSettings());

  switch (action) {
    case 'start':
      state = pomo.start(state, cfg, now);
      break;
    case 'pause':
      state = pomo.pause(state, now);
      break;
    case 'skip':
      state = pomo.advance(state, cfg, now, { completed: false, running: true }).state;
      break;
    case 'reset':
      state = pomo.reset();
      break;
    default:
      return state; // 'get'
  }
  await setPomodoro(state);
  await enforceBlockSets(now); // a focus session may have just begun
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

async function bootstrap(): Promise<void> {
  const settings = await getSettings();
  chrome.idle.setDetectionInterval(Math.max(15, settings.idleSeconds));
  await pruneDaily(settings);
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
  await sync();
  await pomodoroTick();
  await pruneDaily(await getSettings());
  // A blocked period can begin while nothing is being tracked.
  await enforceBlockSets();
});

chrome.tabs.onActivated.addListener(() => sync());

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.url) {
    await sync();
    await guardNavigation(tab);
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
async function guardNavigation(tab: chrome.tabs.Tab | undefined): Promise<void> {
  if (!tab?.url) return;
  const settings = await getSettings();
  const parsed = parseUrl(tab.url, 0);
  if (!parsed) return;

  const hit = await blockingSetFor(parsed.domain, settings, Date.now());
  if (hit) {
    try {
      await chrome.tabs.update(tab.id, {
        url: blockPageUrl(parsed.domain, hit.set, hit.status, tab.url)
      });
    } catch {
      /* tab already closed */
    }
    return;
  }

  if (!settings.blockOnLimit) return;
  const limitMinutes = settings.limits?.[parsed.domain];
  if (!limitMinutes) return;

  const { snooze } = await getState();
  if (Date.now() < (snooze[parsed.domain] || 0)) return;

  const used = await getTodaySeconds(parsed.domain);
  if (used >= limitMinutes * 60) {
    await blockTabsFor(parsed.domain, used / 60, limitMinutes);
  }
}

/* ------------------------------------------------------------ UI messages */

chrome.runtime.onMessage.addListener((msg: WorkerRequest, sender, sendResponse) => {
  (async () => {
    switch (msg?.type) {
      case 'heartbeat': {
        // From the content script: media is playing in this tab.
        const tabId = sender.tab?.id;
        if (tabId == null) return sendResponse({ ok: false });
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
        return sendResponse({ ok: true });
      }
      case 'getCurrent': {
        const { tracking } = await getState();
        const todaySeconds = tracking ? await getTodaySeconds(tracking.domain) : 0;
        const liveSeconds = tracking ? Math.round((Date.now() - tracking.startedAt) / 1000) : 0;
        return sendResponse({
          tracking,
          todaySeconds: todaySeconds + liveSeconds,
          liveSeconds
        });
      }
      case 'snooze': {
        const domain = toDomain(msg.domain);
        const { snooze } = await getState();
        snooze[domain] = Date.now() + (msg.minutes || 5) * 60 * 1000;
        await S.set({ snooze });
        return sendResponse({ ok: true });
      }
      case 'pomodoro': {
        const state = await pomodoroAction(msg.action);
        return sendResponse({ ok: true, ...(await pomodoroSnapshot(state)) });
      }
      case 'blockStatus': {
        const settings = await getSettings();
        const ctx = await blockContext();
        const now = Date.now();
        const sets: Record<string, BlockStatus> = {};
        for (const set of settings.blockSets || []) sets[set.id] = blockStatus(set, ctx, now);
        const siteBlocks = bsets.activeSiteBlocks(ctx.state.siteBlocks, now);
        return sendResponse({ ok: true, now, sets, siteBlocks });
      }
      case 'lockdown': {
        const minutes = Math.min(1440, Math.max(1, Math.round(Number(msg.minutes) || 0)));
        const settings = await getSettings();
        if (!(settings.blockSets || []).some((set) => set.id === msg.setId)) {
          return sendResponse({ ok: false, error: 'unknown block set' });
        }
        const state = await updateBlockState((st) => {
          // A lockdown can be extended but never shortened.
          st.lockdown[msg.setId] = Math.max(
            st.lockdown[msg.setId] || 0,
            Date.now() + minutes * 60000
          );
        });
        await enforceBlockSets();
        return sendResponse({ ok: true, until: state.lockdown[msg.setId] });
      }
      case 'settingsChanged': {
        const settings = await getSettings();
        chrome.idle.setDetectionInterval(Math.max(15, settings.idleSeconds));
        if (settings.retentionDays) await pruneOlderThan(settings.retentionDays);
        await sync();
        await enforceBlockSets();
        return sendResponse({ ok: true });
      }
      case 'flushNow': {
        await sync();
        return sendResponse({ ok: true });
      }
      default:
        return sendResponse({ ok: false, error: 'unknown message' });
    }
  })();
  return true; // response is sent asynchronously
});

// Make sure the alarm exists even when Chrome has just restarted the worker.
chrome.alarms.get(ALARM_FLUSH).then((a) => {
  if (!a) chrome.alarms.create(ALARM_FLUSH, { periodInMinutes: FLUSH_MINUTES });
});

export { DEFAULT_SETTINGS };
