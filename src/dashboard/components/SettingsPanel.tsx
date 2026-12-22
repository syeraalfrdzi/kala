import React, { useState } from 'react';
import MinutesInput from '../../ui/MinutesInput.tsx';
import Switch from '../../ui/Switch.tsx';
import { parseSites } from '../../lib/blocksets.ts';
import type { Settings, SettingsChange } from '../../lib/db.ts';
import { POMO_RANGE } from '../../lib/pomodoro.ts';

interface SettingsPanelProps {
  settings: Settings;
  onChange: (change: SettingsChange) => Promise<void>;
}

export default function SettingsPanel({ settings, onChange: set }: SettingsPanelProps) {
  const [newExclude, setNewExclude] = useState('');

  function addExclude(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const domains = parseSites(newExclude);
    if (!domains.length) return;
    set((s) => ({ excludes: [...new Set([...s.excludes, ...domains])] }));
    setNewExclude('');
  }

  return (
    <div className="stack">
      <section className="card">
        <h3 className="chart-title">Accuracy</h3>
        <p className="chart-caveat">The settings that decide when the clock stops running.</p>

        <Switch
          label="Count playing video and audio as active"
          checked={settings.countMediaAsActive}
          onChange={(countMediaAsActive) => set({ countMediaAsActive })}
        >
          Watching a film produces no clicks and no mouse movement. Without this, viewing time reads
          as idle and disappears from the record.
        </Switch>

        <div className="field">
          <label htmlFor="idle">Stop after no activity for</label>
          <div className="row">
            <select
              id="idle"
              value={settings.idleSeconds}
              onChange={(e) => set({ idleSeconds: Number(e.target.value) })}
            >
              <option value={30}>30 seconds</option>
              <option value={60}>1 minute</option>
              <option value={120}>2 minutes</option>
              <option value={300}>5 minutes</option>
            </select>
          </div>
          <div className="hint">
            A locked screen always stops the clock, whatever this is set to.
          </div>
        </div>

        <div className="field">
          <label htmlFor="gap">Gap that separates two sessions</label>
          <div className="row">
            <select
              id="gap"
              value={settings.sessionGapSeconds}
              onChange={(e) => set({ sessionGapSeconds: Number(e.target.value) })}
            >
              <option value={15}>15 seconds</option>
              <option value={30}>30 seconds</option>
              <option value={60}>1 minute</option>
              <option value={300}>5 minutes</option>
            </select>
          </div>
          <div className="hint">
            Returning to the same site after this gap counts as a new visit. This is what makes the
            "how many times a day" number mean anything.
          </div>
        </div>

        <div className="field">
          <label htmlFor="depth">Page breakdown depth</label>
          <div className="row">
            <select
              id="depth"
              value={settings.pathDepth}
              onChange={(e) => set({ pathDepth: Number(e.target.value) })}
            >
              <option value={0}>Domain only</option>
              <option value={1}>One level — youtube.com/watch</option>
              <option value={2}>Two levels — github.com/user/repo</option>
            </select>
          </div>
          <div className="hint">Query strings and fragments are never stored.</div>
        </div>
      </section>

      <section className="card">
        <h3 className="chart-title">Limits &amp; blocking</h3>
        <p className="chart-caveat">Per-domain limits are set from the table or the popup.</p>

        <Switch
          label="Redirect tabs to a reminder page once the limit is passed"
          checked={settings.blockOnLimit}
          onChange={(blockOnLimit) => set({ blockOnLimit })}
        >
          Turn this off and you only get a notification.
        </Switch>

        <div className="field">
          <label htmlFor="warn">Early warning at</label>
          <div className="row">
            <select
              id="warn"
              value={settings.warnAtPercent}
              onChange={(e) => set({ warnAtPercent: Number(e.target.value) })}
            >
              <option value={50}>50% of the limit</option>
              <option value={75}>75% of the limit</option>
              <option value={80}>80% of the limit</option>
              <option value={90}>90% of the limit</option>
            </select>
          </div>
        </div>
      </section>

      <section className="card">
        <h3 className="chart-title">Pomodoro</h3>
        <p className="chart-caveat">
          The focus timer in the popup. Changes apply from the next phase on.
        </p>

        <div className="field">
          <label htmlFor="pomo-focus">Focus session</label>
          <div className="row">
            <MinutesInput
              id="pomo-focus"
              className="minutes"
              {...POMO_RANGE.focus}
              value={settings.pomoFocusMin}
              onCommit={(n) => set({ pomoFocusMin: n })}
            />
            <span className="muted tiny">minutes (1–{POMO_RANGE.focus.max})</span>
          </div>
        </div>

        <div className="field">
          <label htmlFor="pomo-short">Short break</label>
          <div className="row">
            <MinutesInput
              id="pomo-short"
              className="minutes"
              {...POMO_RANGE.short}
              value={settings.pomoShortMin}
              onCommit={(n) => set({ pomoShortMin: n })}
            />
            <span className="muted tiny">minutes (1–{POMO_RANGE.short.max})</span>
          </div>
        </div>

        <div className="field">
          <label htmlFor="pomo-long">Long break</label>
          <div className="row">
            <MinutesInput
              id="pomo-long"
              className="minutes"
              {...POMO_RANGE.long}
              value={settings.pomoLongMin}
              onCommit={(n) => set({ pomoLongMin: n })}
            />
            <span className="muted tiny">minutes (1–{POMO_RANGE.long.max}), after every</span>
            <MinutesInput
              id="pomo-every"
              className="minutes"
              {...POMO_RANGE.every}
              aria-label="Focus sessions before a long break"
              value={settings.pomoLongEvery}
              onCommit={(n) => set({ pomoLongEvery: n })}
            />
            <span className="muted tiny">focus sessions</span>
          </div>
        </div>

        <Switch
          label="Start the next phase automatically"
          checked={settings.pomoAutoStart}
          onChange={(pomoAutoStart) => set({ pomoAutoStart })}
        >
          Turn this off and each break or focus session waits for you to press Start.
        </Switch>
      </section>

      <section className="card">
        <h3 className="chart-title">Ignored domains</h3>
        <p className="chart-caveat">
          Never tracked at all. Subdomains are ignored too. Start with <b>+</b> to make an
          exception, or use <b>*</b> for every site.
        </p>
        <form className="row" onSubmit={addExclude}>
          <input
            placeholder="e.g. mail.google.com"
            value={newExclude}
            onChange={(e) => setNewExclude(e.target.value)}
            style={{ flex: 1 }}
          />
          <button type="submit">Add</button>
        </form>
        <div className="chiplist">
          {settings.excludes.length === 0 && <span className="muted tiny">None yet.</span>}
          {settings.excludes.map((d) => (
            <span className="chip" key={d}>
              {d}
              <button
                onClick={() => set((s) => ({ excludes: s.excludes.filter((x) => x !== d) }))}
                aria-label={`Remove ${d}`}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      </section>
    </div>
  );
}
