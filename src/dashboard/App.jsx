import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  getByDateRange,
  getAllRows,
  getSettings,
  saveSettings,
  deleteDomain,
} from "../lib/db.ts";
import {
  dateKey,
  lastNDates,
  formatDuration,
  formatHour,
} from "../lib/time.ts";
import TopDomains from "./components/TopDomains.jsx";
import HourChart from "./components/HourChart.jsx";
import TrendChart from "./components/TrendChart.jsx";
import DomainTable from "./components/DomainTable.jsx";
import SettingsPanel from "./components/SettingsPanel.jsx";
import DataPanel from "./components/DataPanel.jsx";
import BlockSetsPanel from "./components/BlockSetsPanel.jsx";
import { UNCATEGORIZED, categoryList } from "../lib/categories.ts";
import { useDialog } from "../ui/Dialog.jsx";

const RANGES = [
  { id: "today", label: "Today", days: 1 },
  { id: "7", label: "7 days", days: 7 },
  { id: "30", label: "30 days", days: 30 },
  { id: "all", label: "All time", days: 0 },
];

const notifyWorker = (type) => {
  try {
    chrome.runtime.sendMessage({ type }, () => void chrome.runtime.lastError);
  } catch {
    /* noop */
  }
};

// "dashboard.html#sites/youtube.com" opens the Sites tab searching for that
// site. The right-click menu's "Custom…" limit uses it.
function readDeepLink() {
  const [tab, ...rest] = decodeURIComponent(location.hash.slice(1)).split("/");
  const tabs = ["overview", "sites", "blocking", "settings", "data"];
  return { tab: tabs.includes(tab) ? tab : "overview", query: rest.join("/") };
}

export default function App() {
  const [deepLink] = useState(readDeepLink);
  const [rangeId, setRangeId] = useState(deepLink.query ? "today" : "7");
  const [tab, setTab] = useState(deepLink.tab);
  const [rows, setRows] = useState([]);
  const [todayRows, setTodayRows] = useState([]);
  const [allRows, setAllRows] = useState([]);
  const [settings, setSettings] = useState(null);
  const [loading, setLoading] = useState(true);
  const ask = useDialog();

  const load = useCallback(async () => {
    setLoading(true);
    const range = RANGES.find((r) => r.id === rangeId);
    // The whole database is loaded too: the Data tab describes all of it,
    // whatever range is selected.
    const [data, today, cfg, all] = await Promise.all([
      range.days
        ? getByDateRange(lastNDates(range.days)[0], dateKey())
        : null,
      getByDateRange(dateKey(), dateKey()),
      getSettings(),
      getAllRows(),
    ]);
    setRows(data || all);
    setTodayRows(today);
    setAllRows(all);
    setSettings(cfg);
    setLoading(false);
  }, [rangeId]);

  useEffect(() => {
    load();
  }, [load]);

  // Ask the service worker to close the slice in progress, so the numbers on
  // screen are not a minute behind reality.
  useEffect(() => {
    notifyWorker("flushNow");
  }, []);

  const view = useMemo(() => {
    const domainRows = rows.filter((r) => r.level === "domain");
    const pathRows = rows.filter((r) => r.level === "path");

    const byDomain = new Map();
    for (const r of domainRows) {
      const cur = byDomain.get(r.domain) || {
        domain: r.domain,
        seconds: 0,
        sessions: 0,
        todaySeconds: 0,
      };
      cur.seconds += r.seconds;
      cur.sessions += r.sessions;
      byDomain.set(r.domain, cur);
    }
    for (const r of todayRows) {
      if (r.level !== "domain") continue;
      const cur = byDomain.get(r.domain);
      if (cur) cur.todaySeconds = r.seconds;
    }

    const paths = {};
    const pathAgg = new Map();
    for (const r of pathRows) {
      const key = `${r.domain}|${r.path}`;
      const cur = pathAgg.get(key) || {
        id: key,
        domain: r.domain,
        path: r.path,
        seconds: 0,
        sessions: 0,
      };
      cur.seconds += r.seconds;
      cur.sessions += r.sessions;
      pathAgg.set(key, cur);
    }
    for (const p of pathAgg.values()) {
      (paths[p.domain] ||= []).push(p);
    }
    Object.values(paths).forEach((list) =>
      list.sort((a, b) => b.seconds - a.seconds),
    );

    const byHour = new Array(24).fill(0);
    for (const r of domainRows) {
      for (let h = 0; h < 24; h++) byHour[h] += r.byHour?.[h] || 0;
    }

    const perDate = new Map();
    for (const r of domainRows) {
      perDate.set(r.date, (perDate.get(r.date) || 0) + r.seconds);
    }
    const range = RANGES.find((x) => x.id === rangeId);
    const dates = range.days
      ? lastNDates(range.days)
      : [...perDate.keys()].sort();
    const trend = dates.map((d) => ({ date: d, seconds: perDate.get(d) || 0 }));

    const domains = [...byDomain.values()].sort(
      (a, b) => b.seconds - a.seconds,
    );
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
      peakHour: byHour.indexOf(Math.max(...byHour)),
    };
  }, [rows, todayRows, rangeId]);

  // Stats for the Data tab: always the whole database, not the range.
  const dbStats = useMemo(() => {
    const domainRows = allRows.filter((r) => r.level === "domain");
    return {
      rowCount: allRows.length,
      domainCount: new Set(domainRows.map((r) => r.domain)).size,
      firstDate: domainRows.length
        ? domainRows.map((r) => r.date).sort()[0]
        : null,
    };
  }, [allRows]);

  async function patchSettings(patch) {
    const next = await saveSettings(patch);
    setSettings(next);
    notifyWorker("settingsChanged");
  }

  async function handleDelete(domain) {
    const ok = await ask({
      title: `Delete ${domain}?`,
      body: "Its entire history is removed, page breakdown included. This cannot be undone.",
      confirmLabel: "Delete history",
      tone: "danger",
    });
    if (!ok) return;
    await deleteDomain(domain);
    load();
  }

  async function handleExclude(domain) {
    await patchSettings({
      excludes: [...new Set([...settings.excludes, domain])],
    });
  }

  async function handleSetCategory(domain, name) {
    // Always store the choice, "Uncategorized" included, so that it can
    // override a built-in guess.
    const categories = { ...settings.categories, [domain]: name };
    const known = categoryList(settings);
    const customCategories =
      name === UNCATEGORIZED || known.includes(name)
        ? settings.customCategories
        : [...settings.customCategories, name];
    await patchSettings({ categories, customCategories });
  }

  async function handleSetLimit(domain, minutes) {
    const limits = { ...settings.limits };
    if (minutes) limits[domain] = minutes;
    else delete limits[domain];
    await patchSettings({ limits });
  }

  if (!settings)
    return (
      <div className="shell">
        <p className="muted">Loading…</p>
      </div>
    );

  const rangeLabel = RANGES.find((r) => r.id === rangeId).label.toLowerCase();
  const avgSession = view.totalSessions
    ? view.totalSeconds / view.totalSessions
    : 0;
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
              <button
                key={r.id}
                aria-pressed={rangeId === r.id}
                onClick={() => setRangeId(r.id)}
              >
                {r.label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <div className="tabs" role="tablist">
        {["overview", "sites", "blocking", "settings", "data"].map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
          >
            {t[0].toUpperCase() + t.slice(1)}
          </button>
        ))}
      </div>

      {loading && <p className="muted tiny">Loading…</p>}

      {tab === "overview" && (
        <>
          <div className="kpis">
            <div className="card kpi">
              <div className="label">Total time</div>
              <div className="value">{formatDuration(view.totalSeconds)}</div>
              <div className="foot">{rangeLabel}</div>
            </div>
            <div className="card kpi">
              <div className="label">Average per active day</div>
              <div className="value">{formatDuration(avgDay)}</div>
              <div className="foot">{view.activeDays} days with activity</div>
            </div>
            <div className="card kpi">
              <div className="label">Visits</div>
              <div className="value">{view.totalSessions}</div>
              <div className="foot">
                {formatDuration(avgSession)} average per visit
              </div>
            </div>
            <div className="card kpi">
              <div className="label">Busiest hour</div>
              <div className="value range">
                {hasData
                  ? `${formatHour(view.peakHour)}:00–${formatHour((view.peakHour + 1) % 24)}:00`
                  : "–"}
              </div>
              <div className="foot">
                {hasData
                  ? `${formatDuration(view.byHour[view.peakHour])} in this hour`
                  : "no activity yet"}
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
              <p className="chart-caveat">
                Summed across every day in this range.
              </p>
              <HourChart byHour={view.byHour} />
            </section>
          </div>

          {rangeId !== "today" && (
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

      {tab === "sites" && (
        <section className="card" style={{ padding: "18px 8px 4px" }}>
          <DomainTable
            domains={view.domains}
            paths={view.paths}
            limits={settings.limits}
            settings={settings}
            initialQuery={deepLink.query}
            onSetCategory={handleSetCategory}
            onDelete={handleDelete}
            onExclude={handleExclude}
            onSetLimit={handleSetLimit}
          />
        </section>
      )}

      {tab === "blocking" && (
        <BlockSetsPanel settings={settings} onChange={patchSettings} />
      )}

      {tab === "settings" && (
        <SettingsPanel settings={settings} onChange={patchSettings} />
      )}

      {tab === "data" && (
        <DataPanel
          settings={settings}
          onChange={patchSettings}
          onReload={load}
          stats={dbStats}
        />
      )}
    </div>
  );
}
