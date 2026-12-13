// Block sets: named groups of sites that are blocked on a schedule, after a
// time allowance, during a lockdown, or while a pomodoro focus session runs.
// Pure functions only — no chrome APIs, no storage.

import { toDomain } from './url.ts';

export type LimitPeriod = 'hour' | 'day' | 'week';

export interface BlockSet {
  id: string;
  name: string;
  enabled: boolean;
  /** e.g. ['youtube.com', '+music.youtube.com']; '+' marks an exception. */
  sites: string[];
  /** Date#getDay() numbers. */
  days: number[];
  /** Blocked inside these, e.g. '0900-1200, 1300-1700'. */
  periods: string;
  limitMinutes: number;
  limitPeriod: LimitPeriod;
  /** true: the allowance applies only inside the periods instead of blocking them. */
  limitWithinPeriods: boolean;
  /** Also block while a pomodoro focus session runs. */
  blockDuringFocus: boolean;
  /** No edits while the set is blocking. */
  lockSettings: boolean;
}

/** Time used in the current allowance window. */
export interface UsageEntry {
  start: number;
  seconds: number;
}

export type BlockReason = 'site' | 'lockdown' | 'focus' | 'period' | 'limit';

export interface Evaluation {
  blocked: boolean;
  reason: BlockReason | null;
  until: number;
}

export interface EvaluateContext {
  now?: number;
  /** Seconds spent in the current allowance window. */
  used?: number;
  lockdownUntil?: number;
  /** When the running pomodoro focus session ends (0 when none is running). */
  focusUntil?: number;
}

export interface PeriodParse {
  ok: boolean;
  ranges: [number, number][];
  normalized: string;
  error?: string;
}

/** { domain: untilTimestamp } */
export type SiteBlocks = Record<string, number>;

export const LIMIT_PERIODS: LimitPeriod[] = ['hour', 'day', 'week'];
export const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

export function newBlockSet(name = 'New block set'): BlockSet {
  return {
    id: `bs_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name,
    enabled: true,
    sites: [],
    days: [...ALL_DAYS],
    periods: '',
    limitMinutes: 0,
    limitPeriod: 'day',
    limitWithinPeriods: false,
    blockDuringFocus: false,
    lockSettings: false
  };
}

/* ------------------------------------------------------------------ sites */

/** Turn free-form text (one site per line, or comma separated) into a list. */
export function parseSites(text: string | null | undefined): string[] {
  const out: string[] = [];
  for (const raw of String(text || '').split(/[\s,]+/)) {
    let entry = raw.trim().toLowerCase();
    if (!entry) continue;
    const exception = entry.startsWith('+');
    if (exception) entry = entry.slice(1);
    if (entry !== '*') {
      entry = (entry.replace(/^[a-z]+:\/\//, '').split(/[/?#]/)[0] ?? '').replace(/^\*\./, '');
      entry = toDomain(entry);
    }
    if (!entry) continue;
    const value = (exception ? '+' : '') + entry;
    if (!out.includes(value)) out.push(value);
  }
  return out;
}

const hostMatches = (domain: string, entry: string): boolean =>
  entry === '*' || domain === entry || domain.endsWith('.' + entry);

/** Is this domain covered by the list? Exceptions ('+') always win. */
export function matchSite(
  domain: string | null | undefined,
  sites: readonly string[] | null | undefined
): boolean {
  const d = toDomain(domain);
  if (!d || !Array.isArray(sites)) return false;
  let hit = false;
  for (const entry of sites) {
    if (entry.startsWith('+')) {
      if (hostMatches(d, entry.slice(1))) return false;
    } else if (hostMatches(d, entry)) {
      hit = true;
    }
  }
  return hit;
}

/* ---------------------------------------------------------------- periods */

const pad = (n: number) => String(n).padStart(2, '0');
const hhmm = (min: number) => `${pad(Math.floor(min / 60))}${pad(min % 60)}`;

/** Parse "0900-1700, 19:00-21:30" into minute ranges. */
export function parsePeriods(text: string | null | undefined): PeriodParse {
  const ranges: [number, number][] = [];
  const parts = String(text || '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  for (const part of parts) {
    const m = /^(\d{1,2}):?(\d{2})\s*-\s*(\d{1,2}):?(\d{2})$/.exec(part);
    if (!m)
      return {
        ok: false,
        ranges: [],
        normalized: '',
        error: `"${part}" is not a time range like 0900-1700.`
      };
    const start = Number(m[1]) * 60 + Number(m[2]);
    const end = Number(m[3]) * 60 + Number(m[4]);
    if (Number(m[2]) > 59 || Number(m[4]) > 59 || start > 1440 || end > 1440) {
      return {
        ok: false,
        ranges: [],
        normalized: '',
        error: `"${part}" is not a valid time of day.`
      };
    }
    if (end <= start) {
      return {
        ok: false,
        ranges: [],
        normalized: '',
        error: `"${part}" ends before it starts. Split overnight ranges: 2200-2400, 0000-0600.`
      };
    }
    ranges.push([start, end]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  return {
    ok: true,
    ranges,
    normalized: ranges.map(([a, b]) => `${hhmm(a)}-${hhmm(b)}`).join(', ')
  };
}

const minuteOfDay = (ts: number) => {
  const d = new Date(ts);
  return d.getHours() * 60 + d.getMinutes();
};

const startOfDay = (ts: number) => {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** The period containing `now`, as [startTs, endTs], or null. */
function currentPeriod(set: BlockSet, now: number): [number, number] | null {
  const { ranges } = parsePeriods(set.periods);
  const minute = minuteOfDay(now);
  const hit = ranges.find(([a, b]) => minute >= a && minute < b);
  if (!hit) return null;
  const day = startOfDay(now);
  return [day + hit[0] * 60000, day + hit[1] * 60000];
}

const hasPeriods = (set: BlockSet) => parsePeriods(set.periods).ranges.length > 0;

const dayActive = (set: BlockSet, now: number) =>
  !Array.isArray(set.days) || set.days.includes(new Date(now).getDay());

/* ------------------------------------------------------------- allowances */

/** Start of the hour / day / week (Monday) that contains `now`. */
export function limitWindowStart(now: number, limitPeriod: LimitPeriod): number {
  const d = new Date(now);
  if (limitPeriod === 'hour') {
    d.setMinutes(0, 0, 0);
    return d.getTime();
  }
  d.setHours(0, 0, 0, 0);
  if (limitPeriod === 'week') d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}

export function limitWindowEnd(now: number, limitPeriod: LimitPeriod): number {
  const d = new Date(limitWindowStart(now, limitPeriod));
  if (limitPeriod === 'hour') d.setHours(d.getHours() + 1);
  else d.setDate(d.getDate() + (limitPeriod === 'week' ? 7 : 1));
  return d.getTime();
}

/** Seconds used in the allowance window that contains `now`. */
export function usedSeconds(
  entry: UsageEntry | null | undefined,
  set: BlockSet,
  now: number
): number {
  if (!entry || entry.start !== limitWindowStart(now, set.limitPeriod)) return 0;
  return entry.seconds || 0;
}

/** Add browsing time to a set's usage entry, starting fresh in a new window. */
export function addUsage(
  entry: UsageEntry | null | undefined,
  set: BlockSet,
  seconds: number,
  now: number
): UsageEntry {
  const start = limitWindowStart(now, set.limitPeriod);
  return { start, seconds: usedSeconds(entry, set, now) + seconds };
}

/** Does time spent right now count against this set's allowance? */
export function countsTowardLimit(set: BlockSet, now: number): boolean {
  if (!set.enabled || !(set.limitMinutes > 0) || !dayActive(set, now)) return false;
  if (set.limitWithinPeriods && hasPeriods(set)) return !!currentPeriod(set, now);
  return true;
}

/* ------------------------------------------------------------- evaluation */

/** Is the set blocking right now, and why? */
export function evaluate(
  set: BlockSet,
  { now = Date.now(), used = 0, lockdownUntil = 0, focusUntil = 0 }: EvaluateContext = {}
): Evaluation {
  const free: Evaluation = { blocked: false, reason: null, until: 0 };

  // A lockdown is a promise already made: it holds even if the set is later
  // disabled or today is not one of its days.
  if (now < lockdownUntil) return { blocked: true, reason: 'lockdown', until: lockdownUntil };
  if (!set.enabled) return free;
  if (set.blockDuringFocus && now < focusUntil)
    return { blocked: true, reason: 'focus', until: focusUntil };
  if (!dayActive(set, now)) return free;

  const period = currentPeriod(set, now);
  const limited = set.limitMinutes > 0;
  const overLimit = limited && used >= set.limitMinutes * 60;
  const resetAt = limitWindowEnd(now, set.limitPeriod);

  if (limited && set.limitWithinPeriods && hasPeriods(set)) {
    if (period && overLimit) {
      return { blocked: true, reason: 'limit', until: Math.min(period[1], resetAt) };
    }
    return free;
  }

  if (period) return { blocked: true, reason: 'period', until: period[1] };
  if (overLimit) return { blocked: true, reason: 'limit', until: resetAt };
  return free;
}

/** Seconds of allowance left, or null when the set has no allowance. */
export function remainingAllowance(set: BlockSet, used: number): number | null {
  if (!(set.limitMinutes > 0)) return null;
  return Math.max(0, set.limitMinutes * 60 - used);
}

/* ------------------------------------------------------- one-off blocks */

/** Id of the block set that "Block this site > Always" adds sites to. */
export const QUICK_SET_ID = 'quick-block';

/**
 * A timed block on one site, made from the right-click menu.
 * Subdomains are covered.
 */
export function siteBlockFor(
  domain: string,
  siteBlocks: SiteBlocks | null | undefined,
  now = Date.now()
): { domain: string; until: number } | null {
  const d = toDomain(domain);
  let best: { domain: string; until: number } | null = null;
  for (const [site, until] of Object.entries(siteBlocks || {})) {
    if (until > now && hostMatches(d, site) && (!best || until > best.until))
      best = { domain: site, until };
  }
  return best;
}

/** Drop the blocks that have run out. */
export function activeSiteBlocks(
  siteBlocks: SiteBlocks | null | undefined,
  now = Date.now()
): SiteBlocks {
  return Object.fromEntries(Object.entries(siteBlocks || {}).filter(([, until]) => until > now));
}

/** Add a site to the always-blocked set, creating that set the first time. */
export function addToQuickSet(
  blockSets: readonly BlockSet[] | null | undefined,
  domain: string
): BlockSet[] {
  const sets = [...(blockSets || [])];
  const index = sets.findIndex((set) => set.id === QUICK_SET_ID);
  if (index === -1) {
    sets.push({
      ...newBlockSet('Blocked sites'),
      id: QUICK_SET_ID,
      periods: '0000-2400',
      sites: [domain]
    });
    return sets;
  }
  const set = sets[index]!;
  // An exception for this exact site would defeat the point; drop it.
  const sites = set.sites.filter((entry) => entry !== `+${domain}`);
  if (!matchSite(domain, sites)) sites.push(domain);
  sets[index] = { ...set, sites };
  return sets;
}

export const REASON_TEXT: Record<BlockReason, string> = {
  site: 'Blocked from the right-click menu',
  lockdown: 'Lockdown',
  focus: 'Pomodoro focus session',
  period: 'Blocked time period',
  limit: 'Time allowance used up'
};
