import React, { useEffect, useRef, useState, useCallback } from 'react';
import { getByDateRange, getSettings, saveSettings } from '../lib/db.ts';
import type { DayRow, Settings } from '../lib/db.ts';
import type { ResponseFor, WorkerMessages, WorkerRequest } from '../lib/messages.ts';
import { dateKey, formatDuration } from '../lib/time.ts';
import Pomodoro from './Pomodoro.tsx';

type Current = WorkerMessages['getCurrent']['response'];

const msg = <R extends WorkerRequest>(payload: R): Promise<ResponseFor<R> | null> =>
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

export default function Popup() {
  const [current, setCurrent] = useState<Current | null>(null);
  const [today, setToday] = useState<DayRow[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [limitDraft, setLimitDraft] = useState('');
  const [showLimit, setShowLimit] = useState(false);
  const tick = useRef<ReturnType<typeof setInterval> | null>(null);

  const refresh = useCallback(async () => {
    const [res, rows, cfg] = await Promise.all([
      msg({ type: 'getCurrent' }),
      getByDateRange(dateKey(), dateKey()),
      getSettings()
    ]);
    setCurrent(res);
    setSettings(cfg);
    setToday(rows.filter((r) => r.level === 'domain').sort((a, b) => b.seconds - a.seconds));
  }, []);

  useEffect(() => {
    refresh();
    // The only timer in the whole extension, and it lives only while the popup
    // is open: the number on screen has to tick, but the recording itself does
    // not depend on it at all.
    tick.current = setInterval(() => {
      setCurrent((c) => (c?.tracking ? { ...c, todaySeconds: c.todaySeconds + 1 } : c));
    }, 1000);
    const slow = setInterval(refresh, 15000);
    return () => {
      clearInterval(tick.current!);
      clearInterval(slow);
    };
  }, [refresh]);

  const domain = current?.tracking?.domain;
  const totalToday = today.reduce((sum, r) => sum + r.seconds, 0);
  const max = today[0]?.seconds || 1;
  const limit = domain && settings?.limits?.[domain];

  async function excludeCurrent() {
    if (!domain || !settings) return;
    const excludes = [...new Set([...settings.excludes, domain])];
    await saveSettings({ excludes });
    await msg({ type: 'settingsChanged' });
    refresh();
  }

  async function applyLimit() {
    if (!domain || !settings) return;
    const minutes = parseInt(limitDraft, 10);
    const limits = { ...settings.limits };
    if (minutes > 0) limits[domain] = minutes;
    else delete limits[domain];
    await saveSettings({ limits });
    await msg({ type: 'settingsChanged' });
    setShowLimit(false);
    setLimitDraft('');
    refresh();
  }

  return (
    <div className="popup">
      <div className="now">
        <span className="domain">{domain || 'Not tracking'}</span>
        <span className={`pill ${domain ? 'live-dot' : 'paused'}`}>
          {domain ? 'running' : 'paused'}
        </span>
      </div>

      <div className="live">
        {domain ? formatDuration(current.todaySeconds) : formatDuration(totalToday)}
      </div>
      <div className="sub">
        {domain
          ? `today on ${domain}${limit ? ` — ${limit} min limit` : ''}`
          : 'total today across all sites'}
      </div>

      <Pomodoro send={msg} />

      <div className="spread tiny muted" style={{ marginBottom: 10 }}>
        <span>Today</span>
        <span className="mono">
          {formatDuration(totalToday)} · {today.length} sites
        </span>
      </div>

      {today.length === 0 ? (
        <div className="empty">Nothing recorded yet today.</div>
      ) : (
        <div className="list">
          {today.slice(0, 5).map((r) => (
            <div className="item" key={r.id}>
              <span className="name">{r.domain}</span>
              <span className="val">
                {formatDuration(r.seconds)} · {r.sessions}×
              </span>
              <span className="track">
                <span
                  className="fill"
                  style={{ width: `${Math.max(2, (r.seconds / max) * 100)}%` }}
                />
              </span>
            </div>
          ))}
        </div>
      )}

      {showLimit && domain && (
        <div className="limitbox">
          <input
            type="number"
            min="1"
            max="1440"
            autoFocus
            placeholder={String(limit || 'minutes')}
            value={limitDraft}
            onChange={(e) => setLimitDraft(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && applyLimit()}
          />
          <span className="tiny muted">min/day for {domain}</span>
          <button className="primary" onClick={applyLimit}>
            Save
          </button>
        </div>
      )}

      <div className="actions">
        <button className="primary" onClick={() => chrome.runtime.openOptionsPage()}>
          Stats
        </button>
        <button disabled={!domain} onClick={() => setShowLimit((v) => !v)}>
          {limit ? 'Edit limit' : 'Set limit'}
        </button>
        <button disabled={!domain} onClick={excludeCurrent} title="Stop tracking this domain">
          Ignore
        </button>
      </div>
    </div>
  );
}
