// Pomodoro state machine. Pure functions only: no chrome APIs, no timers.
//
// Like the tracking engine, nothing here counts down. A running phase is just
// an `endsAt` timestamp; the remaining time is always derived from the clock.
// That is what lets the timer survive the service worker being killed.

export type Phase = 'focus' | 'short' | 'long';
export type PhaseOrIdle = Phase | 'idle';

export interface PomodoroState {
  phase: PhaseOrIdle;
  paused: boolean;
  /** When the running phase ends (0 while paused / idle). */
  endsAt: number;
  /** What is left while paused. */
  remainingMs: number;
  /** Full length of the current phase. */
  totalMs: number;
  /** Focus sessions completed in this run. */
  done: number;
  /** Block sets chosen at start, enforced during this run's focus. */
  blockSetIds: string[];
}

export interface PomodoroConfig {
  focusMin: number;
  shortMin: number;
  longMin: number;
  longEvery: number;
  autoStart: boolean;
  blockSetIds: string[];
}

/** The settings fields the pomodoro reads. */
export interface PomodoroSettings {
  pomoFocusMin?: unknown;
  pomoShortMin?: unknown;
  pomoLongMin?: unknown;
  pomoLongEvery?: unknown;
  pomoAutoStart?: unknown;
  pomoBlockSetIds?: unknown;
}

export interface AdvanceResult {
  state: PomodoroState;
  finished: PhaseOrIdle;
  counted: boolean;
}

export const PHASES: Phase[] = ['focus', 'short', 'long'];

export const PHASE_LABEL: Record<PhaseOrIdle, string> = {
  idle: 'Pomodoro',
  focus: 'Focus',
  short: 'Short break',
  long: 'Long break'
};

export const IDLE_STATE: Readonly<PomodoroState> = Object.freeze({
  phase: 'idle',
  paused: false,
  endsAt: 0,
  remainingMs: 0,
  totalMs: 0,
  done: 0,
  blockSetIds: []
});

const clampInt = (value: unknown, min: number, max: number, fallback: number): number => {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

/** Pull the pomodoro knobs out of the settings object, sanitised. */
export function pomodoroConfig(settings: PomodoroSettings = {}): PomodoroConfig {
  return {
    focusMin: clampInt(settings.pomoFocusMin, 1, 180, 25),
    shortMin: clampInt(settings.pomoShortMin, 1, 60, 5),
    longMin: clampInt(settings.pomoLongMin, 1, 120, 15),
    longEvery: clampInt(settings.pomoLongEvery, 2, 12, 4),
    autoStart: settings.pomoAutoStart === true,
    blockSetIds: Array.isArray(settings.pomoBlockSetIds) ? settings.pomoBlockSetIds : []
  };
}

export function phaseMs(phase: PhaseOrIdle, cfg: PomodoroConfig): number {
  if (phase === 'focus') return cfg.focusMin * 60000;
  if (phase === 'short') return cfg.shortMin * 60000;
  if (phase === 'long') return cfg.longMin * 60000;
  return 0;
}

export function isRunning(state: PomodoroState): boolean {
  return state.phase !== 'idle' && !state.paused;
}

/** Milliseconds left in the current phase. */
export function remainingMs(state: PomodoroState, now: number = Date.now()): number {
  if (state.phase === 'idle') return 0;
  if (state.paused) return state.remainingMs;
  return Math.max(0, state.endsAt - now);
}

function begin(
  phase: Phase,
  cfg: PomodoroConfig,
  now: number,
  done: number,
  running: boolean,
  blockSetIds: string[]
): PomodoroState {
  const totalMs = phaseMs(phase, cfg);
  return {
    phase,
    paused: !running,
    endsAt: running ? now + totalMs : 0,
    remainingMs: running ? 0 : totalMs,
    totalMs,
    done,
    blockSetIds
  };
}

/** Start a focus session from idle (with the chosen block sets), or resume a paused phase. */
export function start(
  state: PomodoroState,
  cfg: PomodoroConfig,
  now: number = Date.now()
): PomodoroState {
  if (state.phase === 'idle') return begin('focus', cfg, now, 0, true, cfg.blockSetIds);
  if (state.paused) {
    return { ...state, paused: false, endsAt: now + state.remainingMs, remainingMs: 0 };
  }
  return state;
}

export function pause(state: PomodoroState, now: number = Date.now()): PomodoroState {
  if (!isRunning(state)) return state;
  return { ...state, paused: true, remainingMs: remainingMs(state, now), endsAt: 0 };
}

export function reset(): PomodoroState {
  return { ...IDLE_STATE };
}

/**
 * Leave the current phase and set up the next one.
 *
 * `completed` is true when the phase ran its full length; false for a skip.
 * Only a completed focus session counts, and only a counted one can earn the
 * long break. The next phase starts running when `running` is true, otherwise
 * it waits paused at its full length.
 */
export function advance(
  state: PomodoroState,
  cfg: PomodoroConfig,
  now: number = Date.now(),
  { completed = true, running = true }: { completed?: boolean; running?: boolean } = {}
): AdvanceResult {
  if (state.phase === 'idle') return { state, finished: 'idle', counted: false };
  const sets = state.blockSetIds || []; // state saved before this field existed has none

  if (state.phase === 'focus') {
    const counted = completed;
    const done = state.done + (counted ? 1 : 0);
    const next = counted && done % cfg.longEvery === 0 ? 'long' : 'short';
    return { state: begin(next, cfg, now, done, running, sets), finished: 'focus', counted };
  }

  return {
    state: begin('focus', cfg, now, state.done, running, sets),
    finished: state.phase,
    counted: false
  };
}

/** True when a running phase has reached its end. */
export function isDue(state: PomodoroState, now: number = Date.now()): boolean {
  return isRunning(state) && now >= state.endsAt;
}

/** 1500000 -> "25:00". Rounds up so the display never shows 00:00 early. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
