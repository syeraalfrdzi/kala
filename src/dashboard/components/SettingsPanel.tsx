import React, { useState } from 'react';
import MinutesInput from '../../ui/MinutesInput.tsx';
import type { Settings } from '../../lib/db.ts';

interface SettingsPanelProps {
  settings: Settings;
  onChange: (patch: Partial<Settings>) => Promise<void>;
}

export default function SettingsPanel({ settings, onChange }: SettingsPanelProps) {
  const [newExclude, setNewExclude] = useState('');

  const set = (patch: Partial<Settings>) => onChange(patch);

  function addExclude(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const d = newExclude
      .trim()
      .toLowerCase()
      .replace(/^www\./, '')
      .replace(/^https?:\/\//, '')
      .split('/')[0];
    if (!d) return;
    set({ excludes: [...new Set([...settings.excludes, d])] });
    setNewExclude('');
  }

  return (
    <div className="stack">
      <section className="card">
        <h3 className="chart-title">Accuracy</h3>
        <p className="chart-caveat">The settings that decide when the clock stops running.</p>

        <div className="switch">
          <input
            id="media"
            type="checkbox"
            checked={settings.countMediaAsActive}
            onChange={(e) => set({ countMediaAsActive: e.target.checked })}
          />
          <label htmlFor="media">
            Count playing video and audio as active
            <div className="hint">
              Watching a film produces no clicks and no mouse movement. Without this, viewing time
              reads as idle and disappears from the record.
            </div>
          </label>
        </div>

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

        <div className="switch">
          <input
            id="block"
            type="checkbox"
            checked={settings.blockOnLimit}
            onChange={(e) => set({ blockOnLimit: e.target.checked })}
          />
          <label htmlFor="block">
            Redirect tabs to a reminder page once the limit is passed
            <div className="hint">Turn this off and you only get a notification.</div>
          </label>
        </div>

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
              min={1}
              max={180}
              value={settings.pomoFocusMin}
              onCommit={(n) => set({ pomoFocusMin: n })}
            />
            <span className="muted tiny">minutes (1–180)</span>
          </div>
        </div>

        <div className="field">
          <label htmlFor="pomo-short">Short break</label>
          <div className="row">
            <MinutesInput
              id="pomo-short"
              className="minutes"
              min={1}
              max={60}
              value={settings.pomoShortMin}
              onCommit={(n) => set({ pomoShortMin: n })}
            />
            <span className="muted tiny">minutes (1–60)</span>
          </div>
        </div>

        <div className="field">
          <label htmlFor="pomo-long">Long break</label>
          <div className="row">
            <MinutesInput
              id="pomo-long"
              className="minutes"
              min={1}
              max={120}
              value={settings.pomoLongMin}
              onCommit={(n) => set({ pomoLongMin: n })}
            />
            <span className="muted tiny">minutes (1–120), after every</span>
            <MinutesInput
              id="pomo-every"
              className="minutes"
              min={2}
              max={12}
              aria-label="Focus sessions before a long break"
              value={settings.pomoLongEvery}
              onCommit={(n) => set({ pomoLongEvery: n })}
            />
            <span className="muted tiny">focus sessions</span>
          </div>
        </div>

        <div className="switch">
          <input
            id="pomo-auto"
            type="checkbox"
            checked={settings.pomoAutoStart}
            onChange={(e) => set({ pomoAutoStart: e.target.checked })}
          />
          <label htmlFor="pomo-auto">
            Start the next phase automatically
            <div className="hint">
              Turn this off and each break or focus session waits for you to press Start.
            </div>
          </label>
        </div>
      </section>

      <section className="card">
        <h3 className="chart-title">Ignored domains</h3>
        <p className="chart-caveat">Never tracked at all. Subdomains are ignored too.</p>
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
                onClick={() => set({ excludes: settings.excludes.filter((x) => x !== d) })}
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
