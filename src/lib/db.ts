// The only storage layer: IndexedDB inside the extension.
// No server, no account, nothing leaves the device.
//
// The data model is deliberately a daily aggregate rather than a raw visit log.
// One row per (date x domain) and one per (date x domain+path), so it grows
// slowly and never needs automatic pruning to stay usable.

import { dateKey, hourOf } from './time.ts';
import type { Level } from './url.ts';
import type { BlockSet, SiteBlocks, UsageEntry } from './blocksets.ts';

const DB_NAME = 'domain-screen-time';
const DB_VERSION = 1;
const STORE_DAYS = 'days';
const STORE_META = 'meta';

export const EXPORT_FORMAT = 'domain-screen-time/v1';

export interface Settings {
  /** chrome.idle threshold. */
  idleSeconds: number;
  /** Playing video/audio still counts as active. */
  countMediaAsActive: boolean;
  /** 1 -> /watch, 2 -> /user/repo, 0 -> domain only. */
  pathDepth: number;
  /** Domains never tracked at all. */
  excludes: string[];
  /** { "youtube.com": 60 } -> minutes per day. */
  limits: Record<string, number>;
  /** Redirect tabs to the reminder page past the limit. */
  blockOnLimit: boolean;
  /** Early warning notification. */
  warnAtPercent: number;
  /** Gap that separates two sessions. */
  sessionGapSeconds: number;
  /** 0 = keep forever. */
  retentionDays: number;
  /** Pomodoro: focus length in minutes. */
  pomoFocusMin: number;
  /** Pomodoro: short break. */
  pomoShortMin: number;
  /** Pomodoro: long break. */
  pomoLongMin: number;
  /** Long break after this many focus sessions. */
  pomoLongEvery: number;
  /** Next phase starts on its own. */
  pomoAutoStart: boolean;
  /** Block sets the next pomodoro run enforces during focus. */
  pomoBlockSetIds: string[];
  /** See lib/blocksets.ts. */
  blockSets: BlockSet[];
  /** { "youtube.com": "Entertainment" } user choices. */
  categories: Record<string, string>;
  /** Category names the user added. */
  customCategories: string[];
}

export interface DayRow {
  /** `${date}|${domain}` or `${date}|${domain}${path}`. */
  id: string;
  date: string;
  level: Level;
  domain: string;
  path: string;
  seconds: number;
  sessions: number;
  byHour: number[];
  firstAt: number;
  lastEndAt: number;
}

/**
 * Runtime state for block sets, kept apart from the settings so that an
 * allowance ticking down never rewrites the configuration.
 */
export interface BlockState {
  /** { [setId]: { start, seconds } } time used in the current window. */
  usage: Record<string, UsageEntry>;
  /** { [setId]: untilTimestamp } */
  lockdown: Record<string, number>;
  /** One-off blocks from the right-click menu. */
  siteBlocks: SiteBlocks;
}

export interface PomodoroDay {
  count: number;
  minutes: number;
}

/** Completed focus sessions per day: { '2026-12-11': { count, minutes } }. */
export type PomodoroLog = Record<string, PomodoroDay>;

export interface ExportPayload {
  format: typeof EXPORT_FORMAT;
  exportedAt: string;
  settings: Settings;
  rows: DayRow[];
}

export type ImportMode = 'merge' | 'replace';

export interface TimeSlice {
  domain: string;
  path?: string;
  seconds: number;
  startedAt: number;
  endedAt: number;
  sessionGapSeconds?: number;
}

interface MetaRow<T> {
  k: string;
  v: T;
}

export const DEFAULT_SETTINGS: Settings = {
  idleSeconds: 60,
  countMediaAsActive: true,
  pathDepth: 1,
  excludes: [],
  limits: {},
  blockOnLimit: true,
  warnAtPercent: 80,
  sessionGapSeconds: 30,
  retentionDays: 0,
  pomoFocusMin: 25,
  pomoShortMin: 5,
  pomoLongMin: 15,
  pomoLongEvery: 4,
  pomoAutoStart: false,
  pomoBlockSetIds: [],
  blockSets: [],
  categories: {},
  customCategories: []
};

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDb(): Promise<IDBDatabase> {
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

function tx(db: IDBDatabase, stores: string[], mode: IDBTransactionMode) {
  const t = db.transaction(stores, mode);
  const done = new Promise<void>((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
  return { t, done };
}

const asPromise = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

/** Read one row of the meta store. */
const getMeta = <T>(store: IDBObjectStore, key: string) =>
  asPromise(store.get(key) as IDBRequest<MetaRow<T> | undefined>);

/* --------------------------------------------------------------- settings */

export async function getSettings(): Promise<Settings> {
  const db = await openDb();
  const { t } = tx(db, [STORE_META], 'readonly');
  const row = await getMeta<Partial<Settings>>(t.objectStore(STORE_META), 'settings');
  return { ...DEFAULT_SETTINGS, ...(row?.v || {}) };
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const current = await getSettings();
  const next = { ...current, ...patch };
  const db = await openDb();
  const { t, done } = tx(db, [STORE_META], 'readwrite');
  t.objectStore(STORE_META).put({ k: 'settings', v: next });
  await done;
  return next;
}

/* --------------------------------------------------------------- pomodoro */

// Completed focus sessions per day. Small enough to live in a single meta row.

export async function getPomodoroLog(): Promise<PomodoroLog> {
  const db = await openDb();
  const { t } = tx(db, [STORE_META], 'readonly');
  const row = await getMeta<PomodoroLog>(t.objectStore(STORE_META), 'pomodoro');
  return row?.v || {};
}

export async function getPomodoroDay(date: string = dateKey()): Promise<PomodoroDay> {
  const log = await getPomodoroLog();
  return log[date] || { count: 0, minutes: 0 };
}

/** Record one completed focus session. Returns that day's new totals. */
export async function addPomodoroSession(
  minutes: number,
  date: string = dateKey()
): Promise<PomodoroDay> {
  const db = await openDb();
  const { t, done } = tx(db, [STORE_META], 'readwrite');
  const store = t.objectStore(STORE_META);
  const row = await getMeta<PomodoroLog>(store, 'pomodoro');
  const log = row?.v || {};
  const day = log[date] || { count: 0, minutes: 0 };
  const next = { count: day.count + 1, minutes: day.minutes + (minutes || 0) };
  log[date] = next;
  store.put({ k: 'pomodoro', v: log });
  await done;
  return next;
}

/* ------------------------------------------------------------- block sets */

export async function getBlockState(): Promise<BlockState> {
  const db = await openDb();
  const { t } = tx(db, [STORE_META], 'readonly');
  const row = await getMeta<Partial<BlockState>>(t.objectStore(STORE_META), 'blockState');
  return { usage: {}, lockdown: {}, siteBlocks: {}, ...(row?.v || {}) };
}

/**
 * Read, change and write the block state inside ONE readwrite transaction,
 * so concurrent callers cannot overwrite each other's changes.
 * `mutate(state)` must be synchronous: awaiting anything that is not an
 * IndexedDB request would let the transaction auto-commit midway.
 */
export async function updateBlockState(mutate: (state: BlockState) => void): Promise<BlockState> {
  const db = await openDb();
  const { t, done } = tx(db, [STORE_META], 'readwrite');
  const store = t.objectStore(STORE_META);
  const row = await getMeta<Partial<BlockState>>(store, 'blockState');
  const state: BlockState = { usage: {}, lockdown: {}, siteBlocks: {}, ...(row?.v || {}) };
  mutate(state);
  store.put({ k: 'blockState', v: state });
  await done;
  return state;
}

export async function saveBlockState(state: BlockState): Promise<BlockState> {
  const db = await openDb();
  const { t, done } = tx(db, [STORE_META], 'readwrite');
  t.objectStore(STORE_META).put({ k: 'blockState', v: state });
  await done;
  return state;
}

/* ---------------------------------------------------------------- writing */

function emptyRow(
  id: string,
  date: string,
  level: Level,
  domain: string,
  path: string | undefined
): DayRow {
  return {
    id,
    date,
    level,
    domain,
    path: level === 'path' ? (path as string) : '',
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
 */
export async function addTime({
  domain,
  path,
  seconds,
  startedAt,
  endedAt,
  sessionGapSeconds = 30
}: TimeSlice): Promise<{ domainSeconds: number; domainSessions: number }> {
  if (!domain || !(seconds > 0)) return { domainSeconds: 0, domainSessions: 0 };

  const date = dateKey(startedAt);
  const hour = hourOf(startedAt);
  const gapMs = sessionGapSeconds * 1000;
  const db = await openDb();
  const { t, done } = tx(db, [STORE_DAYS], 'readwrite');
  const store = t.objectStore(STORE_DAYS);

  const targets: { level: Level; id: string }[] = [{ level: 'domain', id: `${date}|${domain}` }];
  if (path) targets.push({ level: 'path', id: `${date}|${domain}${path}` });

  let domainSeconds = 0;
  let domainSessions = 0;

  for (const target of targets) {
    const existing = await asPromise(store.get(target.id) as IDBRequest<DayRow | undefined>);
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

export async function getByDateRange(fromDate: string, toDate: string): Promise<DayRow[]> {
  const db = await openDb();
  const { t } = tx(db, [STORE_DAYS], 'readonly');
  const idx = t.objectStore(STORE_DAYS).index('date');
  return asPromise(idx.getAll(IDBKeyRange.bound(fromDate, toDate)) as IDBRequest<DayRow[]>);
}

export async function getAllRows(): Promise<DayRow[]> {
  const db = await openDb();
  const { t } = tx(db, [STORE_DAYS], 'readonly');
  return asPromise(t.objectStore(STORE_DAYS).getAll() as IDBRequest<DayRow[]>);
}

/** Seconds already spent on one domain today. */
export async function getTodaySeconds(domain: string, date: string = dateKey()): Promise<number> {
  const db = await openDb();
  const { t } = tx(db, [STORE_DAYS], 'readonly');
  const row = await asPromise(
    t.objectStore(STORE_DAYS).get(`${date}|${domain}`) as IDBRequest<DayRow | undefined>
  );
  return row ? row.seconds : 0;
}

/* ----------------------------------------------------------- data control */

/** Delete a domain's entire history, path rows included. */
export async function deleteDomain(domain: string): Promise<number> {
  const db = await openDb();
  const { t, done } = tx(db, [STORE_DAYS], 'readwrite');
  const store = t.objectStore(STORE_DAYS);
  const rows = await asPromise(
    store.index('domain').getAll(IDBKeyRange.only(domain)) as IDBRequest<DayRow[]>
  );
  rows.forEach((r) => store.delete(r.id));
  await done;
  return rows.length;
}

/** Delete data older than n days. 0 = keep forever. */
export async function pruneOlderThan(days: number): Promise<number> {
  if (!days) return 0;
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - days);
  const cutoffKey = dateKey(cutoff.getTime());
  const db = await openDb();
  const { t, done } = tx(db, [STORE_DAYS], 'readwrite');
  const store = t.objectStore(STORE_DAYS);
  const rows = await asPromise(
    store.index('date').getAll(IDBKeyRange.upperBound(cutoffKey, true)) as IDBRequest<DayRow[]>
  );
  rows.forEach((r) => store.delete(r.id));
  await done;
  return rows.length;
}

export async function clearAll(): Promise<void> {
  const db = await openDb();
  const { t, done } = tx(db, [STORE_DAYS], 'readwrite');
  t.objectStore(STORE_DAYS).clear();
  await done;
}

export async function exportAll(): Promise<ExportPayload> {
  const [rows, settings] = await Promise.all([getAllRows(), getSettings()]);
  return {
    format: EXPORT_FORMAT,
    exportedAt: new Date().toISOString(),
    settings,
    rows
  };
}

/**
 * Import an export file. 'merge' adds seconds onto matching dates,
 * 'replace' overwrites everything.
 *
 * `payload` comes from a file the user picked, so nothing about its shape is
 * trusted until it has been checked.
 */
export async function importAll(payload: unknown, mode: ImportMode = 'merge'): Promise<number> {
  const file = payload as Partial<ExportPayload> | null | undefined;
  if (!file || file.format !== EXPORT_FORMAT || !Array.isArray(file.rows)) {
    throw new Error('Unrecognised file. Please choose an export from this extension.');
  }
  if (mode === 'replace') await clearAll();

  const db = await openDb();
  const { t, done } = tx(db, [STORE_DAYS], 'readwrite');
  const store = t.objectStore(STORE_DAYS);
  let imported = 0;

  for (const incoming of file.rows as Partial<DayRow>[]) {
    // A row without its date and domain would be stored as garbage.
    if (!incoming?.id || typeof incoming.date !== 'string' || typeof incoming.domain !== 'string')
      continue;
    imported += 1;
    const existing =
      mode === 'merge'
        ? await asPromise(store.get(incoming.id) as IDBRequest<DayRow | undefined>)
        : null;
    if (!existing) {
      store.put(incoming);
      continue;
    }
    const byHour = new Array<number>(24).fill(0);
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
  if (file.settings && mode === 'replace') await saveSettings(file.settings);
  return imported;
}
