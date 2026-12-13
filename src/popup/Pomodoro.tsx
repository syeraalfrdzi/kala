import React, { useCallback, useEffect, useState } from 'react';
import {
  PHASE_LABEL,
  formatClock,
  isDue,
  isRunning,
  phaseMs,
  remainingMs
} from '../lib/pomodoro.ts';
import { saveSettings } from '../lib/db.ts';
import type { Settings } from '../lib/db.ts';
import type {
  PomodoroAction,
  PomodoroSnapshot,
  ResponseFor,
  WorkerRequest
} from '../lib/messages.ts';
import MinutesInput from '../ui/MinutesInput.tsx';

/**
 * The focus timer. The service worker owns the state; this component only
 * draws it. The countdown on screen is derived from `endsAt` every second, so
 * closing and reopening the popup never makes it drift.
 */
interface PomodoroProps {
  send: <R extends WorkerRequest>(payload: R) => Promise<ResponseFor<R> | null>;
}

export default function Pomodoro({ send }: PomodoroProps) {
  const [snap, setSnap] = useState<PomodoroSnapshot | null>(null);
  const [now, setNow] = useState(Date.now());

  const act = useCallback(
    async (action: PomodoroAction) => {
      const res = await send({ type: 'pomodoro', action });
      if (res?.ok) setSnap(res);
    },
    [send]
  );

  useEffect(() => {
    act('get');
  }, [act]);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, []);

  // When the phase runs out while the popup is open, ask the worker to roll
  // over instead of waiting for its alarm.
  const due = snap ? isDue(snap.state, now) : false;
  useEffect(() => {
    if (due) act('get');
  }, [due, act]);

  // Lengths and the block set choice are plain settings; the worker reads
  // them when a phase (or, for block sets, a run) begins.
  const setSetting = useCallback(
    async (patch: Partial<Settings>) => {
      await saveSettings(patch);
      act('get');
    },
    [act]
  );

  if (!snap) return <hr />;

  // Default: a worker still running the previous build sends no blockSets.
  const { state, config, today, blockSets = [] } = snap;
  const picked = new Set(config.blockSetIds);
  const togglePick = (id: string) => {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    setSetting({ pomoBlockSetIds: blockSets.map((b) => b.id).filter((b) => next.has(b)) });
  };
  const blocking = blockSets.filter((b) => (state.blockSetIds || []).includes(b.id));
  const idle = state.phase === 'idle';
  const running = isRunning(state);
  const left = idle ? phaseMs('focus', config) : remainingMs(state, now);
  const progress = idle || !state.totalMs ? 0 : 1 - left / state.totalMs;
  const inCycle = state.done % config.longEvery;
  // Right after the last focus session of a cycle, show the row as full.
  const filled = state.phase === 'long' ? config.longEvery : inCycle;

  return (
    <div className="pomo">
      <div className="pomo-head">
        <span className={`pomo-phase ${state.phase}`}>
          {PHASE_LABEL[state.phase]}
          {state.paused && !idle ? ' · paused' : ''}
        </span>
        <span className="pomo-dots" title={`${today.count} focus sessions today`}>
          {Array.from({ length: config.longEvery }, (_, i) => (
            <i key={i} className={i < filled ? 'on' : ''} />
          ))}
          <span className="tiny muted" style={{ marginLeft: 4 }}>
            {today.count} today
          </span>
        </span>
      </div>

      <div className="pomo-body">
        <span className={`pomo-clock ${running ? '' : 'paused'}`}>{formatClock(left)}</span>
        <span className="pomo-controls">
          {running ? (
            <button onClick={() => act('pause')}>Pause</button>
          ) : (
            <button className="primary" onClick={() => act('start')}>
              {idle ? 'Start focus' : 'Start'}
            </button>
          )}
          {!idle && (
            <button onClick={() => act('skip')} title="Skip to the next phase">
              Skip
            </button>
          )}
          {!idle && (
            <button className="ghost" onClick={() => act('reset')} title="Stop the timer">
              Reset
            </button>
          )}
        </span>
      </div>

      {idle && (
        <div className="pomo-lengths tiny muted">
          <label>
            Focus
            <MinutesInput
              min={1}
              max={180}
              value={config.focusMin}
              onCommit={(n) => setSetting({ pomoFocusMin: n })}
            />
          </label>
          <label>
            Break
            <MinutesInput
              min={1}
              max={60}
              value={config.shortMin}
              onCommit={(n) => setSetting({ pomoShortMin: n })}
            />
          </label>
          <label>
            Long
            <MinutesInput
              min={1}
              max={120}
              value={config.longMin}
              onCommit={(n) => setSetting({ pomoLongMin: n })}
            />
          </label>
          <span>min</span>
        </div>
      )}

      {idle && blockSets.length > 0 && (
        <div className="pomo-sets tiny muted">
          <span>Block during focus (optional):</span>
          {blockSets.map((b) => (
            <label key={b.id}>
              <input type="checkbox" checked={picked.has(b.id)} onChange={() => togglePick(b.id)} />
              {b.name}
            </label>
          ))}
        </div>
      )}

      {!idle && blocking.length > 0 && (
        <div className="pomo-sets tiny muted">
          Blocking during focus: {blocking.map((b) => b.name).join(', ')}
        </div>
      )}

      {!idle && (
        <div className={`pomo-bar ${state.phase === 'focus' ? '' : 'break'}`}>
          <span style={{ width: `${Math.min(100, Math.max(0, progress * 100))}%` }} />
        </div>
      )}
    </div>
  );
}
