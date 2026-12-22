// The only storage layer: IndexedDB inside the extension.
// No server, no account, nothing leaves the device.
//
// The data model is deliberately a daily aggregate rather than a raw visit log.
// One row per (date x domain) and one per (date x domain+path), so it grows
// slowly and never needs automatic pruning to stay usable.

import { dateKey, hourOf } from './time.ts';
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
  /** See rowId. */
  id: string;
  date: string;
  level: 'domain' | 'path';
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

function openDb(): Promise<IDBDatabase> {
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

/** Open one store in its own transaction. `done` settles once the writes are committed. */
function tx(db: IDBDatabase, name: string, mode: IDBTransactionMode) {
  const t = db.transaction(name, mode);
  const done = new Promise<void>((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
  return { store: t.objectStore(name), done };
}

const asPromise = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

/** Read one value from the meta store. */
async function readMeta<T>(key: string): Promise<T | undefined> {
  const { store } = tx(await openDb(), STORE_META, 'readonly');
  const row = await asPromise<MetaRow<T> | undefined>(store.get(key));
  return row?.v;
}

/**
 * Read, change and write one meta value inside ONE readwrite transaction, so
 * concurrent callers cannot overwrite each other's changes.
 * `change` must be synchronous: awaiting anything that is not an IndexedDB
 * request would let the transaction auto-commit midway.
 */
async function updateMeta<T>(key: string, change: (stored: T | undefined) => T): Promise<T> {
  const { store, done } = tx(await openDb(), STORE_META, 'readwrite');
  const row = await asPromise<MetaRow<T> | undefined>(store.get(key));
  const next = change(row?.v);
  store.put({ k: key, v: next });
  await done;
  return next;
}

/* --------------------------------------------------------------- settings */

/** New values, or a function of the stored settings when they depend on the old ones. */
export type SettingsChange = Partial<Settings> | ((current: Settings) => Partial<Settings>);

/** Stored settings over the defaults. A null field (from an edited export) counts as not set. */
const withDefaults = (stored: Partial<Settings> = {}): Settings => ({
  ...DEFAULT_SETTINGS,
  ...Object.fromEntries(Object.entries(stored).filter(([, value]) => value != null))
});

export async function getSettings(): Promise<Settings> {
  return withDefaults(await readMeta<Partial<Settings>>('settings'));
}

export function saveSettings(change: SettingsChange): Promise<Settings> {
  return updateMeta<Settings>('settings', (stored) => {
    const current = withDefaults(stored);
    return { ...current, ...(typeof change === 'function' ? change(current) : change) };
  });
}

/** The daily limits with one domain's limit set, or removed when `minutes` is 0 or null. */
export function withLimit(
  limits: Settings['limits'],
  domain: string,
  minutes: number | null
): Settings['limits'] {
  const next = { ...limits };
  if (minutes) next[domain] = minutes;
  else delete next[domain];
  return next;
}

/* --------------------------------------------------------------- pomodoro */

// Completed focus sessions per day. Small enough to live in a single meta row.

/** Today's completed sessions. */
export async function getPomodoroDay(): Promise<PomodoroDay> {
  const log = await readMeta<PomodoroLog>('pomodoro');
  return log?.[dateKey()] || { count: 0, minutes: 0 };
}

/** Record one completed focus session. */
export async function addPomodoroSession(minutes: number, date: string): Promise<void> {
  await updateMeta<PomodoroLog>('pomodoro', (log) => {
    const day = log?.[date] || { count: 0, minutes: 0 };
    return { ...log, [date]: { count: day.count + 1, minutes: day.minutes + minutes } };
  });
}

/* ------------------------------------------------------------- block sets */

const withBlockDefaults = (stored?: Partial<BlockState>): BlockState => ({
  usage: {},
  lockdown: {},
  siteBlocks: {},
  ...stored
});

export async function getBlockState(): Promise<BlockState> {
  return withBlockDefaults(await readMeta<Partial<BlockState>>('blockState'));
}

/** Change the block state atomically. `mutate` must be synchronous (see updateMeta). */
export function updateBlockState(mutate: (state: BlockState) => void): Promise<BlockState> {
  return updateMeta<BlockState>('blockState', (stored) => {
    const state = withBlockDefaults(stored);
    mutate(state);
    return state;
  });
}

/* ---------------------------------------------------------------- writing */

/** A domain row's id, or a page row's when there is a path. */
const rowId = (date: string, domain: string, path = '') => `${date}|${domain}${path}`;

/**
 * Add one slice of time and return the domain's new total for that day.
 * Called often by the service worker, so everything happens inside a single
 * transaction.
 */
export async function addTime({
  domain,
  path,
  seconds,
  startedAt,
  endedAt,
  sessionGapSeconds = 30
}: TimeSlice): Promise<number> {
  if (!domain || !(seconds > 0)) return 0;

  const date = dateKey(startedAt);
  const hour = hourOf(startedAt);
  const gapMs = sessionGapSeconds * 1000;
  const { store, done } = tx(await openDb(), STORE_DAYS, 'readwrite');

  const targets: Pick<DayRow, 'id' | 'level' | 'path'>[] = [
    { id: rowId(date, domain), level: 'domain', path: '' }
  ];
  if (path) targets.push({ id: rowId(date, domain, path), level: 'path', path });

  let domainSeconds = 0;

  for (const target of targets) {
    const existing = await asPromise<DayRow | undefined>(store.get(target.id));
    const row: DayRow = existing || {
      ...target,
      date,
      domain,
      seconds: 0,
      sessions: 0,
      byHour: new Array(24).fill(0),
      firstAt: 0,
      lastEndAt: 0
    };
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

    if (target.level === 'domain') domainSeconds = row.seconds;
  }

  await done;
  return domainSeconds;
}

/* ---------------------------------------------------------------- queries */

export async function getByDateRange(fromDate: string, toDate: string): Promise<DayRow[]> {
  const { store } = tx(await openDb(), STORE_DAYS, 'readonly');
  return asPromise<DayRow[]>(store.index('date').getAll(IDBKeyRange.bound(fromDate, toDate)));
}

export async function getAllRows(): Promise<DayRow[]> {
  const { store } = tx(await openDb(), STORE_DAYS, 'readonly');
  return asPromise<DayRow[]>(store.getAll());
}

/** Seconds already spent on one domain today. */
export async function getTodaySeconds(domain: string): Promise<number> {
  const { store } = tx(await openDb(), STORE_DAYS, 'readonly');
  const row = await asPromise<DayRow | undefined>(store.get(rowId(dateKey(), domain)));
  return row ? row.seconds : 0;
}

/* ----------------------------------------------------------- data control */

/** Delete every row an index range covers. Returns how many. */
async function deleteRows(index: 'domain' | 'date', range: IDBKeyRange): Promise<number> {
  const { store, done } = tx(await openDb(), STORE_DAYS, 'readwrite');
  const rows = await asPromise<DayRow[]>(store.index(index).getAll(range));
  rows.forEach((r) => store.delete(r.id));
  await done;
  return rows.length;
}

/** Delete a domain's entire history, path rows included. */
export function deleteDomain(domain: string): Promise<number> {
  return deleteRows('domain', IDBKeyRange.only(domain));
}

/** Delete data older than n days. 0 = keep forever. */
export async function pruneOlderThan(days: number): Promise<number> {
  if (!days) return 0;
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - days);
  return deleteRows('date', IDBKeyRange.upperBound(dateKey(cutoff.getTime()), true));
}

export async function clearAll(): Promise<void> {
  const { store, done } = tx(await openDb(), STORE_DAYS, 'readwrite');
  store.clear();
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

/** Does a row from a file have the fields its key and every query rely on? */
const isUsableRow = (row: Partial<DayRow> | null): row is DayRow =>
  [row?.id, row?.date, row?.domain].every((value) => value && typeof value === 'string');

/**
 * Import an export file. 'merge' adds seconds onto matching dates,
 * 'replace' overwrites everything.
 *
 * `payload` comes from a file the user picked, so nothing about its shape is
 * trusted until it has been checked. Broken rows are skipped.
 */
export async function importAll(payload: unknown, mode: ImportMode = 'merge'): Promise<number> {
  const file = payload as Partial<ExportPayload> | null | undefined;
  if (!file || file.format !== EXPORT_FORMAT || !Array.isArray(file.rows)) {
    throw new Error('Unrecognised file. Please choose an export from this extension.');
  }
  const rows = file.rows.filter(isUsableRow);
  if (mode === 'replace' && file.rows.length && !rows.length) {
    throw new Error('No usable rows in this file. Nothing was changed.');
  }

  const { store, done } = tx(await openDb(), STORE_DAYS, 'readwrite');
  // In the same transaction as the writes below, so the old history is only
  // gone once the new one is stored.
  if (mode === 'replace') store.clear();

  for (const incoming of rows) {
    const existing =
      mode === 'merge' ? await asPromise<DayRow | undefined>(store.get(incoming.id)) : null;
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
  return rows.length;
}
