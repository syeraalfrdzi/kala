import { useEffect, useMemo, useState } from 'react';
import { addSite } from '../lib/blocksets.ts';
import {
  getByDateRange,
  getAllRows,
  getSettings,
  saveSettings,
  deleteDomain,
  withLimit
} from '../lib/db.ts';
import { dateKey, lastNDates, formatDuration, formatHour } from '../lib/time.ts';
import type { DayRow, Settings, SettingsChange } from '../lib/db.ts';
import { send } from '../lib/messages.ts';
import TopDomains from './components/TopDomains.tsx';
import HourChart from './components/HourChart.tsx';
import TrendChart from './components/TrendChart.tsx';
import DomainTable from './components/DomainTable.tsx';
import type { DomainSummary, PathSummary } from './components/DomainTable.tsx';
import SettingsPanel from './components/SettingsPanel.tsx';
import DataPanel from './components/DataPanel.tsx';
import BlockSetsPanel from './components/BlockSetsPanel.tsx';
import { UNCATEGORIZED, categoryList } from '../lib/categories.ts';
import { useDialog } from '../ui/Dialog.tsx';

const TABS = ['overview', 'sites', 'blocking', 'settings', 'data'];

const RANGES = [
  { id: 'today', label: 'Today', days: 1 },
  { id: '7', label: '7 days', days: 7 },
  { id: '30', label: '30 days', days: 30 },
  { id: 'all', label: 'All time', days: 0 }
];

// "dashboard.html#sites/youtube.com" opens the Sites tab searching for that
// site. The right-click menu's "Custom…" limit uses it.
function readDeepLink() {
  const [tab, ...rest] = decodeURIComponent(location.hash.slice(1)).split('/');
  return { tab: TABS.includes(tab) ? tab : 'overview', query: rest.join('/') };
}

export default function App() {
  const [deepLink] = useState(readDeepLink);
  const [rangeId, setRangeId] = useState(deepLink.query ? 'today' : '7');
  const [tab, setTab] = useState(deepLink.tab);
  const [rows, setRows] = useState<DayRow[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  /** The range `rows` belongs to; the selected one is still loading when they differ. */
  const [shown, setShown] = useState<(typeof RANGES)[number]>();
  const [version, setVersion] = useState(0);
  const ask = useDialog();

  const range = RANGES.find((r) => r.id === rangeId)!;

  const reload = () => setVersion((v) => v + 1);

  // Read only the selected range: the whole history keeps growing. "All time"
  // is the slow one, so a read the user has moved on from is dropped.
  useEffect(() => {
    let current = true;
    (async () => {
      const data = await (range.days
        ? getByDateRange(lastNDates(range.days)[0], dateKey())
        : getAllRows());
      // Read last, so a setting changed during a slow read is not undone on screen.
      const cfg = await getSettings();
      if (!current) return;
      setRows(data);
      setSettings(cfg);
      setShown(range);
    })();
    return () => {
      current = false;
    };
  }, [range, version]);

  // Ask the service worker to close the slice in progress and read again, so
  // the numbers are not a minute behind. Also on every return to this page:
  // "Stats" in the popup brings an open dashboard back instead of loading it.
  // Another tab hides the page, another window or the popup only takes its focus.
  useEffect(() => {
    const refresh = async () => {
      if (document.hidden) return;
      await send({ type: 'flushNow' });
      reload();
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, []);

  const view = useMemo(() => {
    const today = dateKey();
    const domainRows = rows.filter((r) => r.level === 'domain');
    const pathRows = rows.filter((r) => r.level === 'path');

    const byDomain = new Map<string, DomainSummary>();
    for (const r of domainRows) {
      const cur = byDomain.get(r.domain) || {
        domain: r.domain,
        seconds: 0,
        sessions: 0,
        todaySeconds: 0
      };
      cur.seconds += r.seconds;
      cur.sessions += r.sessions;
      if (r.date === today) cur.todaySeconds = r.seconds;
      byDomain.set(r.domain, cur);
    }

    const paths: Record<string, PathSummary[]> = {};
    const pathAgg = new Map<string, PathSummary>();
    for (const r of pathRows) {
      const key = `${r.domain}|${r.path}`;
      const cur = pathAgg.get(key) || {
        id: key,
        domain: r.domain,
        path: r.path,
        seconds: 0,
        sessions: 0
      };
      cur.seconds += r.seconds;
      cur.sessions += r.sessions;
      pathAgg.set(key, cur);
    }
    for (const p of pathAgg.values()) {
      (paths[p.domain] ||= []).push(p);
    }
    Object.values(paths).forEach((list) => list.sort((a, b) => b.seconds - a.seconds));

    const byHour: number[] = new Array(24).fill(0);
    for (const r of domainRows) {
      for (let h = 0; h < 24; h++) byHour[h] += r.byHour?.[h] || 0;
    }

    const perDate = new Map<string, number>();
    for (const r of domainRows) {
      perDate.set(r.date, (perDate.get(r.date) || 0) + r.seconds);
    }
    const dates = range.days ? lastNDates(range.days) : [...perDate.keys()].sort();
    const trend = dates.map((d) => ({ date: d, seconds: perDate.get(d) || 0 }));

    const domains = [...byDomain.values()].sort((a, b) => b.seconds - a.seconds);
    const totalSeconds = domains.reduce((s, d) => s + d.seconds, 0);
    const totalSessions = domains.reduce((s, d) => s + d.sessions, 0);
    const activeDays = [...perDate.values()].filter((v) => v > 0).length;

    return {
      domains,
      paths,
      byHour,
      trend,
      totalSeconds,
      totalSessions,
      activeDays,
      peakHour: byHour.indexOf(Math.max(...byHour))
    };
  }, [rows, range]);

  /** Resolves once the worker has applied the change, which may delete old data. */
  async function patchSettings(change: SettingsChange) {
    setSettings(await saveSettings(change));
    await send({ type: 'settingsChanged' });
  }

  async function handleDelete(domain: string) {
    const ok = await ask({
      title: `Delete ${domain}?`,
      body: 'Its entire history is removed, page breakdown included. This cannot be undone.',
      confirmLabel: 'Delete history',
      tone: 'danger'
    });
    if (!ok) return;
    await deleteDomain(domain);
    reload();
  }

  async function handleExclude(domain: string) {
    await patchSettings((s) => ({ excludes: addSite(s.excludes, domain) }));
  }

  async function handleSetCategory(domain: string, name: string) {
    // Always store the choice, "Uncategorized" included, so that it can
    // override a built-in guess.
    await patchSettings((s) => ({
      categories: { ...s.categories, [domain]: name },
      customCategories:
        name === UNCATEGORIZED || categoryList(s).includes(name)
          ? s.customCategories
          : [...s.customCategories, name]
    }));
  }

  async function handleSetLimit(domain: string, minutes: number | null) {
    await patchSettings((s) => ({ limits: withLimit(s.limits, domain, minutes) }));
  }

  if (!settings)
    return (
      <div className="shell">
        <p className="muted">Loading…</p>
      </div>
    );

  const avgSession = view.totalSessions ? view.totalSeconds / view.totalSessions : 0;
  const avgDay = view.activeDays ? view.totalSeconds / view.activeDays : 0;
  const hasData = view.totalSeconds > 0;

  return (
    <div className="shell">
      <header className="top">
        <div>
          <h1>Kala</h1>
          <div className="sub">All data stays on this device.</div>
        </div>
        <div className="filters">
          <div className="seg" role="group" aria-label="Time range">
            {RANGES.map((r) => (
              <button key={r.id} aria-pressed={rangeId === r.id} onClick={() => setRangeId(r.id)}>
                {r.label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
            {t[0].toUpperCase() + t.slice(1)}
          </button>
        ))}
      </div>

      {shown !== range && <p className="muted tiny">Loading…</p>}

      {tab === 'overview' && (
        <>
          <div className="kpis">
            <div className="card kpi">
              <div className="label">Total time</div>
              <div className="value">{formatDuration(view.totalSeconds)}</div>
              <div className="foot">{range.label.toLowerCase()}</div>
            </div>
            <div className="card kpi">
              <div className="label">Average per active day</div>
              <div className="value">{formatDuration(avgDay)}</div>
              <div className="foot">{view.activeDays} days with activity</div>
            </div>
            <div className="card kpi">
              <div className="label">Visits</div>
              <div className="value">{view.totalSessions}</div>
              <div className="foot">{formatDuration(avgSession)} average per visit</div>
            </div>
            <div className="card kpi">
              <div className="label">Busiest hour</div>
              <div className="value range">
                {hasData
                  ? `${formatHour(view.peakHour)}:00–${formatHour((view.peakHour + 1) % 24)}:00`
                  : '–'}
              </div>
              <div className="foot">
                {hasData
                  ? `${formatDuration(view.byHour[view.peakHour])} in this hour`
                  : 'no activity yet'}
              </div>
            </div>
            <div className="card kpi">
              <div className="label">Sites</div>
              <div className="value">{view.domains.length}</div>
              <div className="foot">different domains visited</div>
            </div>
          </div>

          <div className="grid2">
            <section className="card">
              <h3 className="chart-title">Time per domain</h3>
              <p className="chart-caveat">
                Only time while the tab was active and you were not idle.
              </p>
              <TopDomains rows={view.domains} />
            </section>

            <section className="card">
              <h3 className="chart-title">Time by hour</h3>
              <p className="chart-caveat">Summed across every day in this range.</p>
              <HourChart byHour={view.byHour} />
            </section>
          </div>

          {rangeId !== 'today' && (
            <div style={{ marginTop: 12 }}>
              <section className="card">
                <h3 className="chart-title">Daily total</h3>
                <p className="chart-caveat">
                  Days without activity are shown as zero, not skipped.
                </p>
                <TrendChart series={view.trend} />
              </section>
            </div>
          )}
        </>
      )}

      {tab === 'sites' && (
        <section className="card" style={{ padding: '18px 8px 4px' }}>
          <DomainTable
            domains={view.domains}
            paths={view.paths}
            settings={settings}
            initialQuery={deepLink.query}
            onSetCategory={handleSetCategory}
            onDelete={handleDelete}
            onExclude={handleExclude}
            onSetLimit={handleSetLimit}
          />
        </section>
      )}

      {tab === 'blocking' && <BlockSetsPanel settings={settings} onChange={patchSettings} />}

      {tab === 'settings' && <SettingsPanel settings={settings} onChange={patchSettings} />}

      {tab === 'data' && (
        <DataPanel
          settings={settings}
          version={version}
          onChange={patchSettings}
          onReload={reload}
        />
      )}
    </div>
  );
}
