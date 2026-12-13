// The only storage layer: IndexedDB inside the extension.
// No server, no account, nothing leaves the device.
//
// The data model is deliberately a daily aggregate rather than a raw visit log.
// One row per (date x domain) and one per (date x domain+path), so it grows
// slowly and never needs automatic pruning to stay usable.

import { dateKey, hourOf } from './time.js';

const DB_NAME = 'domain-screen-time';
const DB_VERSION = 1;
const STORE_DAYS = 'days';
const STORE_META = 'meta';

export const DEFAULT_SETTINGS = {
  idleSeconds: 60,          // chrome.idle threshold
  countMediaAsActive: true, // playing video/audio still counts as active
  pathDepth: 1,             // 1 -> /watch, 2 -> /user/repo, 0 -> domain only
  excludes: [],             // domains never tracked at all
  limits: {},               // { "youtube.com": 60 }  -> minutes per day
  blockOnLimit: true,       // redirect tabs to the reminder page past the limit
  warnAtPercent: 80,        // early warning notification
  sessionGapSeconds: 30,    // gap that separates two sessions
  retentionDays: 0,         // 0 = keep forever
  pomoFocusMin: 25,         // pomodoro: focus length in minutes
  pomoShortMin: 5,          // pomodoro: short break
  pomoLongMin: 15,          // pomodoro: long break
  pomoLongEvery: 4,         // long break after this many focus sessions
  pomoAutoStart: false,     // next phase starts on its own
  pomoBlockSetIds: [],      // block sets the next pomodoro run enforces during focus
  blockSets: [],            // see lib/blocksets.js
  categories: {},           // { "youtube.com": "Entertainment" } user choices
  customCategories: []      // category names the user added
};

let dbPromise = null;

export function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_DAYS)) {
        const s = db.createObjectStore(STORE_DAYS, { keyPath: 'id' });
        s.createIndex('date', 'date', { unique: false });
        s.createIndex('domain', 'domain', { unique: false });
        s.createIndex('level', 'level', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'k' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(db, stores, mode) {
  const t = db.transaction(stores, mode);
  const done = new Promise((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
  return { t, done };
}

const asPromise = (req) =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

/* --------------------------------------------------------------- settings */

export async function getSettings() {
  const db = await openDb();
  const { t } = tx(db, [STORE_META], 'readonly');
  const row = await asPromise(t.objectStore(STORE_META).get('settings'));
  return { ...DEFAULT_SETTINGS, ...(row?.v || {}) };
}

export async function saveSettings(patch) {
  const current = await getSettings();
  const next = { ...current, ...patch };
  const db = await openDb();
  const { t, done } = tx(db, [STORE_META], 'readwrite');
  t.objectStore(STORE_META).put({ k: 'settings', v: next });
  await done;
  return next;
}

/* --------------------------------------------------------------- pomodoro */

// Completed focus sessions per day: { '2026-12-11': { count, minutes } }.
// Small enough to live in a single meta row.

export async function getPomodoroLog() {
  const db = await openDb();
  const { t } = tx(db, [STORE_META], 'readonly');
  const row = await asPromise(t.objectStore(STORE_META).get('pomodoro'));
  return row?.v || {};
}

export async function getPomodoroDay(date = dateKey()) {
  const log = await getPomodoroLog();
  return log[date] || { count: 0, minutes: 0 };
}

/** Record one completed focus session. Returns that day's new totals. */
export async function addPomodoroSession(minutes, date = dateKey()) {
  const db = await openDb();
  const { t, done } = tx(db, [STORE_META], 'readwrite');
  const store = t.objectStore(STORE_META);
  const row = await asPromise(store.get('pomodoro'));
  const log = row?.v || {};
  const day = log[date] || { count: 0, minutes: 0 };
  log[date] = { count: day.count + 1, minutes: day.minutes + (minutes || 0) };
  store.put({ k: 'pomodoro', v: log });
  await done;
  return log[date];
}

/* ------------------------------------------------------------- block sets */

// Runtime state for block sets, kept apart from the settings so that an
// allowance ticking down never rewrites the configuration:
//   usage:    { [setId]: { start, seconds } }  time used in the current window
//   lockdown: { [setId]: untilTimestamp }
//   siteBlocks: { [domain]: untilTimestamp }   one-off blocks from the right-click menu

export async function getBlockState() {
  const db = await openDb();
  const { t } = tx(db, [STORE_META], 'readonly');
  const row = await asPromise(t.objectStore(STORE_META).get('blockState'));
  return { usage: {}, lockdown: {}, siteBlocks: {}, ...(row?.v || {}) };
}

/**
 * Read, change and write the block state inside ONE readwrite transaction,
 * so concurrent callers cannot overwrite each other's changes.
 * `mutate(state)` must be synchronous: awaiting anything that is not an
 * IndexedDB request would let the transaction auto-commit midway.
 */
export async function updateBlockState(mutate) {
  const db = await openDb();
  const { t, done } = tx(db, [STORE_META], 'readwrite');
  const store = t.objectStore(STORE_META);
  const row = await asPromise(store.get('blockState'));
  const state = { usage: {}, lockdown: {}, siteBlocks: {}, ...(row?.v || {}) };
  mutate(state);
  store.put({ k: 'blockState', v: state });
  await done;
  return state;
}

export async function saveBlockState(state) {
  const db = await openDb();
  const { t, done } = tx(db, [STORE_META], 'readwrite');
  t.objectStore(STORE_META).put({ k: 'blockState', v: state });
  await done;
  return state;
}

/* ---------------------------------------------------------------- writing */

function emptyRow(id, date, level, domain, path) {
  return {
    id, date, level, domain,
    path: level === 'path' ? path : '',
    seconds: 0,
    sessions: 0,
    byHour: new Array(24).fill(0),
    firstAt: 0,
    lastEndAt: 0
  };
}

/**
 * Add one slice of time. Called often by the service worker, so everything
 * happens inside a single transaction.
 *
 * @returns {Promise<{domainSeconds:number, domainSessions:number}>}
 */
export async function addTime({ domain, path, seconds, startedAt, endedAt, sessionGapSeconds = 30 }) {
  if (!domain || !(seconds > 0)) return { domainSeconds: 0, domainSessions: 0 };

  const date = dateKey(startedAt);
  const hour = hourOf(startedAt);
  const gapMs = sessionGapSeconds * 1000;
  const db = await openDb();
  const { t, done } = tx(db, [STORE_DAYS], 'readwrite');
  const store = t.objectStore(STORE_DAYS);

  const targets = [{ level: 'domain', id: `${date}|${domain}` }];
  if (path) targets.push({ level: 'path', id: `${date}|${domain}${path}` });

  let domainSeconds = 0;
  let domainSessions = 0;

  for (const target of targets) {
    const existing = await asPromise(store.get(target.id));
    const row = existing || emptyRow(target.id, date, target.level, domain, path);
    if (!Array.isArray(row.byHour) || row.byHour.length !== 24) {
      row.byHour = new Array(24).fill(0);
    }

    // A new session whenever this slice does not continue the previous one.
    const isNewSession = !row.lastEndAt || startedAt - row.lastEndAt > gapMs;
    if (isNewSession) row.sessions += 1;

    row.seconds += seconds;
    row.byHour[hour] += seconds;
    row.lastEndAt = endedAt;
    if (!row.firstAt) row.firstAt = startedAt;

    store.put(row);

    if (target.level === 'domain') {
      domainSeconds = row.seconds;
      domainSessions = row.sessions;
    }
  }

  await done;
  return { domainSeconds, domainSessions };
}

/* ---------------------------------------------------------------- queries */

export async function getByDateRange(fromDate, toDate) {
  const db = await openDb();
  const { t } = tx(db, [STORE_DAYS], 'readonly');
  const idx = t.objectStore(STORE_DAYS).index('date');
  return asPromise(idx.getAll(IDBKeyRange.bound(fromDate, toDate)));
}

export async function getAllRows() {
  const db = await openDb();
  const { t } = tx(db, [STORE_DAYS], 'readonly');
  return asPromise(t.objectStore(STORE_DAYS).getAll());
}

/** Seconds already spent on one domain today. */
export async function getTodaySeconds(domain, date = dateKey()) {
  const db = await openDb();
  const { t } = tx(db, [STORE_DAYS], 'readonly');
  const row = await asPromise(t.objectStore(STORE_DAYS).get(`${date}|${domain}`));
  return row ? row.seconds : 0;
}

/* ----------------------------------------------------------- data control */

/** Delete a domain's entire history, path rows included. */
export async function deleteDomain(domain) {
  const db = await openDb();
  const { t, done } = tx(db, [STORE_DAYS], 'readwrite');
  const store = t.objectStore(STORE_DAYS);
  const rows = await asPromise(store.index('domain').getAll(IDBKeyRange.only(domain)));
  rows.forEach((r) => store.delete(r.id));
  await done;
  return rows.length;
}

/** Delete data older than n days. 0 = keep forever. */
export async function pruneOlderThan(days) {
  if (!days) return 0;
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - days);
  const cutoffKey = dateKey(cutoff.getTime());
  const db = await openDb();
  const { t, done } = tx(db, [STORE_DAYS], 'readwrite');
  const store = t.objectStore(STORE_DAYS);
  const rows = await asPromise(store.index('date').getAll(IDBKeyRange.upperBound(cutoffKey, true)));
  rows.forEach((r) => store.delete(r.id));
  await done;
  return rows.length;
}

export async function clearAll() {
  const db = await openDb();
  const { t, done } = tx(db, [STORE_DAYS], 'readwrite');
  t.objectStore(STORE_DAYS).clear();
  await done;
}

export async function exportAll() {
  const [rows, settings] = await Promise.all([getAllRows(), getSettings()]);
  return {
    format: 'domain-screen-time/v1',
    exportedAt: new Date().toISOString(),
    settings,
    rows
  };
}

/**
 * Import an export file. 'merge' adds seconds onto matching dates,
 * 'replace' overwrites everything.
 */
export async function importAll(payload, mode = 'merge') {
  if (!payload || payload.format !== 'domain-screen-time/v1' || !Array.isArray(payload.rows)) {
    throw new Error('Unrecognised file. Please choose an export from this extension.');
  }
  if (mode === 'replace') await clearAll();

  const db = await openDb();
  const { t, done } = tx(db, [STORE_DAYS], 'readwrite');
  const store = t.objectStore(STORE_DAYS);
  let imported = 0;

  for (const incoming of payload.rows) {
    // A row without its date and domain would be stored as garbage.
    if (!incoming?.id || typeof incoming.date !== 'string' || typeof incoming.domain !== 'string') continue;
    imported += 1;
    const existing = mode === 'merge' ? await asPromise(store.get(incoming.id)) : null;
    if (!existing) {
      store.put(incoming);
      continue;
    }
    const byHour = new Array(24).fill(0);
    for (let i = 0; i < 24; i++) {
      byHour[i] = (existing.byHour?.[i] || 0) + (incoming.byHour?.[i] || 0);
    }
    // Earliest known start; 0 (unknown) only when neither side has one.
    const earliest = Math.min(existing.firstAt || Infinity, incoming.firstAt || Infinity);
    const firstAt = Number.isFinite(earliest) ? earliest : 0;
    store.put({
      ...existing,
      seconds: (existing.seconds || 0) + (incoming.seconds || 0),
      sessions: (existing.sessions || 0) + (incoming.sessions || 0),
      byHour,
      firstAt,
      lastEndAt: Math.max(existing.lastEndAt || 0, incoming.lastEndAt || 0)
    });
  }

  await done;
  if (payload.settings && mode === 'replace') await saveSettings(payload.settings);
  return imported;
}
