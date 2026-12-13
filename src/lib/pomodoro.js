// Pomodoro state machine. Pure functions only: no chrome APIs, no timers.
//
// Like the tracking engine, nothing here counts down. A running phase is just
// an `endsAt` timestamp; the remaining time is always derived from the clock.
// That is what lets the timer survive the service worker being killed.

export const PHASES = ['focus', 'short', 'long'];

export const PHASE_LABEL = {
  idle: 'Pomodoro',
  focus: 'Focus',
  short: 'Short break',
  long: 'Long break'
};

export const IDLE_STATE = Object.freeze({
  phase: 'idle',   // 'idle' | 'focus' | 'short' | 'long'
  paused: false,
  endsAt: 0,       // when the running phase ends (0 while paused / idle)
  remainingMs: 0,  // what is left while paused
  totalMs: 0,      // full length of the current phase
  done: 0,         // focus sessions completed in this run
  blockSetIds: []  // block sets chosen at start, enforced during this run's focus
});

const clampInt = (value, min, max, fallback) => {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

/** Pull the pomodoro knobs out of the settings object, sanitised. */
export function pomodoroConfig(settings = {}) {
  return {
    focusMin: clampInt(settings.pomoFocusMin, 1, 180, 25),
    shortMin: clampInt(settings.pomoShortMin, 1, 60, 5),
    longMin: clampInt(settings.pomoLongMin, 1, 120, 15),
    longEvery: clampInt(settings.pomoLongEvery, 2, 12, 4),
    autoStart: settings.pomoAutoStart === true,
    blockSetIds: Array.isArray(settings.pomoBlockSetIds) ? settings.pomoBlockSetIds : []
  };
}

export function phaseMs(phase, cfg) {
  if (phase === 'focus') return cfg.focusMin * 60000;
  if (phase === 'short') return cfg.shortMin * 60000;
  if (phase === 'long') return cfg.longMin * 60000;
  return 0;
}

export function isRunning(state) {
  return state.phase !== 'idle' && !state.paused;
}

/** Milliseconds left in the current phase. */
export function remainingMs(state, now = Date.now()) {
  if (state.phase === 'idle') return 0;
  if (state.paused) return state.remainingMs;
  return Math.max(0, state.endsAt - now);
}

function begin(phase, cfg, now, done, running, blockSetIds) {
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
export function start(state, cfg, now = Date.now()) {
  if (state.phase === 'idle') return begin('focus', cfg, now, 0, true, cfg.blockSetIds);
  if (state.paused) {
    return { ...state, paused: false, endsAt: now + state.remainingMs, remainingMs: 0 };
  }
  return state;
}

export function pause(state, now = Date.now()) {
  if (!isRunning(state)) return state;
  return { ...state, paused: true, remainingMs: remainingMs(state, now), endsAt: 0 };
}

export function reset() {
  return { ...IDLE_STATE };
}

/**
 * Leave the current phase and set up the next one.
 *
 * `completed` is true when the phase ran its full length; false for a skip.
 * Only a completed focus session counts, and only a counted one can earn the
 * long break. The next phase starts running when `running` is true, otherwise
 * it waits paused at its full length.
 *
 * @returns {{ state: object, finished: string, counted: boolean }}
 */
export function advance(state, cfg, now = Date.now(), { completed = true, running = true } = {}) {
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
export function isDue(state, now = Date.now()) {
  return isRunning(state) && now >= state.endsAt;
}

/** 1500000 -> "25:00". Rounds up so the display never shows 00:00 early. */
export function formatClock(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
