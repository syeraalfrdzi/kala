import React, { useCallback, useEffect, useRef, useState } from 'react';
import MinutesInput from '../../ui/MinutesInput.tsx';
import {
  REASON_TEXT,
  newBlockSet,
  parsePeriods,
  parseSites,
  remainingAllowance
} from '../../lib/blocksets.ts';
import type { BlockSet, LimitPeriod, SiteBlocks } from '../../lib/blocksets.ts';
import type { Settings } from '../../lib/db.ts';
import type { BlockStatus, ResponseFor, WorkerRequest } from '../../lib/messages.ts';
import { formatDuration } from '../../lib/time.ts';
import { useDialog } from '../../ui/Dialog.tsx';

// Monday first, mapped onto Date#getDay() numbers.
const DAYS: [number, string][] = [
  [1, 'Mon'],
  [2, 'Tue'],
  [3, 'Wed'],
  [4, 'Thu'],
  [5, 'Fri'],
  [6, 'Sat'],
  [0, 'Sun']
];

const send = <R extends WorkerRequest>(payload: R): Promise<ResponseFor<R> | null> =>
  new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(payload, (res: ResponseFor<R> | undefined) => {
        void chrome.runtime.lastError;
        resolve(res || null);
      });
    } catch {
      resolve(null);
    }
  });

const clock = (ts: number) => {
  const d = new Date(ts);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString()
    ? time
    : `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
};

/** A text field that keeps a local draft and commits on blur. */
function useDraft<T>(value: T): [T, React.Dispatch<React.SetStateAction<T>>] {
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    setDraft(value);
  }, [value]);
  return [draft, setDraft];
}

interface BlockSetCardProps {
  set: BlockSet;
  status: BlockStatus | undefined;
  onPatch: (change: Partial<BlockSet>) => void;
  onDelete: () => void;
  onLockdown: (minutes: number) => void;
}

function BlockSetCard({ set, status, onPatch, onDelete, onLockdown }: BlockSetCardProps) {
  const [name, setName] = useDraft(set.name);
  const [sites, setSites] = useDraft(set.sites.join('\n'));
  const [periods, setPeriods] = useDraft(set.periods);
  const [periodError, setPeriodError] = useState<string | undefined>('');
  const [lockMinutes, setLockMinutes] = useState(30);

  const blocked = !!status?.blocked;
  // "Lock settings" is a commitment device: while the set is blocking, its
  // own rules cannot be loosened from here.
  const locked = blocked && (set.lockSettings || status.reason === 'lockdown');
  const id = (suffix: string) => `${set.id}-${suffix}`;

  function commitPeriods() {
    const parsed = parsePeriods(periods);
    if (!parsed.ok) {
      setPeriodError(parsed.error);
      return;
    }
    setPeriodError('');
    setPeriods(parsed.normalized);
    if (parsed.normalized !== set.periods) onPatch({ periods: parsed.normalized });
  }

  function commitSites() {
    const list = parseSites(sites);
    setSites(list.join('\n'));
    if (list.join('\n') !== set.sites.join('\n')) onPatch({ sites: list });
  }

  function toggleDay(day: number) {
    const days = set.days.includes(day) ? set.days.filter((d) => d !== day) : [...set.days, day];
    onPatch({ days });
  }

  const left = remainingAllowance(set, status?.used || 0);
  let statusText = 'Not blocking right now.';
  if (!set.enabled && !blocked) statusText = 'Turned off.';
  else if (blocked) {
    statusText =
      `Blocking now — ${REASON_TEXT[status.reason!].toLowerCase()}` +
      (status.until ? `, until ${clock(status.until)}.` : '.');
  } else if (left != null) {
    statusText = `${formatDuration(left)} of ${set.limitMinutes} min left this ${set.limitPeriod}.`;
  }

  return (
    <section className={`card blockset${blocked ? ' is-blocking' : ''}`}>
      <div className="spread">
        <input
          className="blockset-name"
          aria-label="Block set name"
          value={name}
          disabled={locked}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => {
            const next = name.trim() || 'Untitled';
            setName(next);
            if (next !== set.name) onPatch({ name: next });
          }}
        />
        <div className="row">
          <span className={`badge${blocked ? ' over' : ''}`}>
            {blocked ? 'Blocking' : set.enabled ? 'On' : 'Off'}
          </span>
          <label className="row tiny" htmlFor={id('on')}>
            <input
              id={id('on')}
              type="checkbox"
              checked={set.enabled}
              disabled={locked}
              onChange={(e) => onPatch({ enabled: e.target.checked })}
            />
            Enabled
          </label>
        </div>
      </div>
      <p className="chart-caveat" role="status">
        {statusText}
      </p>

      {locked && (
        <p className="notice">
          This set is locked while it is blocking. You can change it again
          {status.until ? ` after ${clock(status.until)}.` : ' once it stops.'}
        </p>
      )}

      <fieldset disabled={locked}>
        <div className="field">
          <label htmlFor={id('sites')}>Sites to block</label>
          <textarea
            id={id('sites')}
            rows={4}
            spellCheck={false}
            placeholder={'youtube.com\nreddit.com\n+old.reddit.com'}
            value={sites}
            onChange={(e) => setSites(e.target.value)}
            onBlur={commitSites}
          />
          <div className="hint">
            One per line. Subdomains are included. Start a line with <b>+</b> to make an exception,
            or use <b>*</b> for every site.
          </div>
        </div>

        <div className="field">
          <span className="field-label" id={id('days')}>
            Active days
          </span>
          <div className="daypick" role="group" aria-labelledby={id('days')}>
            {DAYS.map(([day, label]) => (
              <button
                key={day}
                type="button"
                aria-pressed={set.days.includes(day)}
                onClick={() => toggleDay(day)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <label htmlFor={id('periods')}>Block during these times</label>
          <div className="row">
            <input
              id={id('periods')}
              placeholder="0900-1200, 1300-1700"
              value={periods}
              style={{ flex: 1 }}
              aria-invalid={!!periodError}
              onChange={(e) => setPeriods(e.target.value)}
              onBlur={commitPeriods}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
            />
            <button
              type="button"
              onClick={() => {
                setPeriodError('');
                onPatch({ periods: '0000-2400' });
              }}
            >
              All day
            </button>
          </div>
          {periodError ? (
            <div className="hint error">{periodError}</div>
          ) : (
            <div className="hint">24-hour times, comma separated. Leave empty for no schedule.</div>
          )}
        </div>

        <div className="field">
          <label htmlFor={id('limit')}>Time allowance</label>
          <div className="row">
            <MinutesInput
              id={id('limit')}
              className="minutes"
              min={0}
              max={1440}
              value={set.limitMinutes}
              onCommit={(n) => onPatch({ limitMinutes: n })}
            />
            <span className="muted tiny">minutes every</span>
            <select
              aria-label="Allowance window"
              value={set.limitPeriod}
              onChange={(e) => onPatch({ limitPeriod: e.target.value as LimitPeriod })}
            >
              <option value="hour">hour</option>
              <option value="day">day</option>
              <option value="week">week</option>
            </select>
          </div>
          <div className="hint">
            Shared by every site in the set. Once it is used up, the set is blocked until the next{' '}
            {set.limitPeriod}. 0 means no allowance.
          </div>
        </div>

        <div className="switch">
          <input
            id={id('within')}
            type="checkbox"
            checked={set.limitWithinPeriods}
            onChange={(e) => onPatch({ limitWithinPeriods: e.target.checked })}
          />
          <label htmlFor={id('within')}>
            Apply the allowance only inside the times above
            <div className="hint">
              Off: the times are blocked outright and the allowance covers the rest of the day. On:
              inside the times you get the allowance, and outside them the sites are free.
            </div>
          </label>
        </div>

        <div className="switch">
          <input
            id={id('focus')}
            type="checkbox"
            checked={set.blockDuringFocus}
            onChange={(e) => onPatch({ blockDuringFocus: e.target.checked })}
          />
          <label htmlFor={id('focus')}>
            Also block during pomodoro focus sessions
            <div className="hint">Breaks are left alone.</div>
          </label>
        </div>

        <div className="switch">
          <input
            id={id('lock')}
            type="checkbox"
            checked={set.lockSettings}
            onChange={(e) => onPatch({ lockSettings: e.target.checked })}
          />
          <label htmlFor={id('lock')}>
            Lock these settings while the set is blocking
            <div className="hint">
              Stops you loosening the rules in the moment you most want to.
            </div>
          </label>
        </div>
      </fieldset>

      <div className="spread blockset-foot">
        <div className="row">
          <MinutesInput
            className="minutes"
            min={1}
            max={1440}
            value={lockMinutes}
            aria-label="Lockdown minutes"
            onCommit={setLockMinutes}
          />
          <button
            type="button"
            disabled={set.sites.length === 0}
            onClick={() => onLockdown(lockMinutes)}
          >
            Start lockdown
          </button>
          <span className="muted tiny">minutes, starting now</span>
        </div>
        <button type="button" className="danger" disabled={locked} onClick={onDelete}>
          Delete set
        </button>
      </div>
    </section>
  );
}

interface BlockSetsPanelProps {
  settings: Settings;
  onChange: (patch: Partial<Settings>) => Promise<void>;
}

export default function BlockSetsPanel({ settings, onChange }: BlockSetsPanelProps) {
  const sets = settings.blockSets || [];
  const [status, setStatus] = useState<Record<string, BlockStatus>>({});
  const [siteBlocks, setSiteBlocks] = useState<SiteBlocks>({});
  const ask = useDialog();

  const refresh = useCallback(async () => {
    const res = await send({ type: 'blockStatus' });
    if (res?.ok) {
      setStatus(res.sets);
      setSiteBlocks(res.siteBlocks || {});
    }
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 15000);
    return () => clearInterval(timer);
  }, [refresh, settings.blockSets]);

  // Saving is async, so two quick edits (a textarea blur, then a click) must
  // build on each other rather than on the list captured at render. The ref
  // holds the newest list; it follows the props only while nothing is saving.
  const latest = useRef(sets);
  const saving = useRef(0);
  if (saving.current === 0) latest.current = sets;

  const save = async (next: BlockSet[]) => {
    latest.current = next;
    saving.current += 1;
    try {
      await onChange({ blockSets: next });
    } finally {
      saving.current -= 1;
    }
    refresh();
  };
  const patch = (id: string, change: Partial<BlockSet>) =>
    save(latest.current.map((s) => (s.id === id ? { ...s, ...change } : s)));

  return (
    <div className="stack">
      <section className="card">
        <div className="spread">
          <div>
            <h3 className="chart-title">Block sets</h3>
            <p className="chart-caveat" style={{ marginBottom: 0 }}>
              Groups of sites blocked on a schedule, after a time allowance, or on demand with a
              lockdown. The per-site daily limits on the Sites tab keep working alongside these.
            </p>
          </div>
          <button
            className="primary"
            onClick={() =>
              save([...latest.current, newBlockSet(`Block set ${latest.current.length + 1}`)])
            }
          >
            Add block set
          </button>
        </div>
      </section>

      {Object.keys(siteBlocks).length > 0 && (
        <section className="card">
          <h3 className="chart-title">Blocked for now</h3>
          <p className="chart-caveat">
            Timed blocks from the right-click menu. They end on their own and cannot be cancelled.
          </p>
          <div className="chiplist">
            {Object.entries(siteBlocks)
              .sort((a, b) => a[1] - b[1])
              .map(([domain, until]) => (
                <span className="chip quick" key={domain}>
                  {domain} <span className="muted">until {clock(until)}</span>
                </span>
              ))}
          </div>
        </section>
      )}

      {sets.length === 0 && (
        <div className="empty-state card">
          No block sets yet. Add one to block distracting sites during work hours, cap them at a few
          minutes an hour, or lock them down for a while. You can also right-click any page and
          choose “Block this site”.
        </div>
      )}

      {sets.map((set) => (
        <BlockSetCard
          key={set.id}
          set={set}
          status={status[set.id]}
          onPatch={(change) => patch(set.id, change)}
          onDelete={async () => {
            const ok = await ask({
              title: `Delete "${set.name}"?`,
              body: 'The block set and its rules are removed. Its sites are no longer blocked.',
              confirmLabel: 'Delete set',
              tone: 'danger'
            });
            if (ok) save(latest.current.filter((s) => s.id !== set.id));
          }}
          onLockdown={async (minutes) => {
            const until = new Date(Date.now() + minutes * 60000);
            const ok = await ask({
              title: `Lock down "${set.name}"?`,
              body: (
                <>
                  <p>
                    {set.sites.filter((s) => !s.startsWith('+')).length} site(s) in this set will be
                    blocked for <b>{minutes} minutes</b>, until about{' '}
                    <b>{clock(until.getTime())}</b>.
                  </p>
                  <p>A lockdown can be extended, but it cannot be cancelled or shortened.</p>
                </>
              ),
              confirmLabel: 'Start lockdown'
            });
            if (!ok) return;
            await send({ type: 'lockdown', setId: set.id, minutes });
            refresh();
          }}
        />
      ))}
    </div>
  );
}
