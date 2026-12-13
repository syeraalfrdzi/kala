import React, { useMemo, useState } from 'react';
import { formatDuration } from '../../lib/time.ts';
import {
  UNCATEGORIZED,
  categoryList,
  categoryOf,
  cleanCategoryName,
  matchesSearch,
  totalsByCategory
} from '../../lib/categories.ts';
import { useDialog } from '../../ui/Dialog.tsx';
import type { Settings } from '../../lib/db.ts';

const NEW_CATEGORY = '__new__';

// One Butter palette tone per category, by position in the list.
const TONES = ['blue', 'purple', 'pink', 'orange', 'cyan', 'green', 'teal', 'red', 'yellow'];
const toneOf = (name: string, names: string[]) =>
  name === UNCATEGORIZED ? 'gray' : TONES[Math.max(0, names.indexOf(name)) % TONES.length];

/** One domain's totals over the selected range, plus today's time. */
export interface DomainSummary {
  domain: string;
  seconds: number;
  sessions: number;
  todaySeconds: number;
}

/** One page (path) under a domain, over the selected range. */
export interface PathSummary {
  id: string;
  domain: string;
  path: string;
  seconds: number;
  sessions: number;
}

interface DomainTableProps {
  domains: DomainSummary[];
  paths: Record<string, PathSummary[]>;
  limits: Settings['limits'];
  settings: Settings;
  initialQuery?: string;
  onDelete: (domain: string) => void;
  onExclude: (domain: string) => void;
  onSetLimit: (domain: string, minutes: number | null) => void;
  onSetCategory: (domain: string, name: string) => void;
}

/**
 * This table doubles as the accessibility table view: every number shown in
 * the charts is readable here as text.
 */
export default function DomainTable({
  domains,
  paths,
  limits,
  settings,
  initialQuery = '',
  onDelete,
  onExclude,
  onSetLimit,
  onSetCategory
}: DomainTableProps) {
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState(initialQuery);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const ask = useDialog();
  const [filter, setFilter] = useState<string | null>(null); // category name, or null for all

  const names = useMemo(() => categoryList(settings), [settings]);
  const rows = useMemo(
    () => domains.map((d) => ({ ...d, category: categoryOf(d.domain, settings.categories) })),
    [domains, settings.categories]
  );
  const totals = useMemo(() => totalsByCategory(rows), [rows]);
  const allSeconds = rows.reduce((sum, r) => sum + r.seconds, 0);
  // A filter for a category that no longer has rows (range changed) is ignored.
  const activeFilter = totals.some((c) => c.name === filter) ? filter : null;
  const visible = rows.filter(
    (r) =>
      (!activeFilter || r.category === activeFilter) &&
      matchesSearch(query, {
        domain: r.domain,
        category: r.category,
        paths: (paths[r.domain] || []).map((p) => p.path)
      })
  );
  const visibleSeconds = visible.reduce((sum, r) => sum + r.seconds, 0);

  // Paging happens after search and filter. The page is clamped rather than
  // reset in an effect, so a shrinking list never shows an empty page.
  const pageCount = Math.max(1, Math.ceil(visible.length / pageSize));
  const current = Math.min(page, pageCount);
  const first = (current - 1) * pageSize;
  const pageRows = visible.slice(first, first + pageSize);

  async function pickCategory(domain: string, value: string) {
    if (value !== NEW_CATEGORY) return onSetCategory(domain, value);
    const typed = await ask({
      title: 'New category',
      body: `It will be applied to ${domain} and added to the list.`,
      input: { label: 'Category name', placeholder: 'e.g. Finance', maxLength: 24 },
      confirmLabel: 'Add category'
    });
    const name = cleanCategoryName(typed);
    if (name) onSetCategory(domain, name);
  }

  function toggle(domain: string) {
    setOpen((prev) => {
      const next = new Set(prev);
      next.has(domain) ? next.delete(domain) : next.add(domain);
      return next;
    });
  }

  function startEdit(domain: string) {
    setEditing(domain);
    setDraft(limits[domain] ? String(limits[domain]) : '');
  }

  function commitEdit(domain: string) {
    const minutes = parseInt(draft, 10);
    onSetLimit(domain, Number.isFinite(minutes) && minutes > 0 ? minutes : null);
    setEditing(null);
  }

  if (!domains.length) {
    return <div className="empty-state">No data in this range.</div>;
  }

  return (
    <>
      <div className="sitebar">
        <input
          type="search"
          className="sitesearch"
          placeholder="Search sites, pages or categories"
          aria-label="Search sites"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(1);
          }}
        />
        <span className="muted tiny" role="status">
          {visible.length === rows.length
            ? `${rows.length} sites`
            : `${visible.length} of ${rows.length} sites · ${formatDuration(visibleSeconds)}`}
        </span>
      </div>

      <div className="catbar" role="group" aria-label="Filter by category">
        <button
          className="catchip"
          aria-pressed={!activeFilter}
          onClick={() => {
            setFilter(null);
            setPage(1);
          }}
        >
          All <span className="mono">{formatDuration(allSeconds)}</span>
        </button>
        {totals.map((c) => (
          <button
            key={c.name}
            className="catchip"
            aria-pressed={activeFilter === c.name}
            onClick={() => {
              setFilter(activeFilter === c.name ? null : c.name);
              setPage(1);
            }}
          >
            <span className={`swatch tone-${toneOf(c.name, names)}`} />
            {c.name} <span className="mono">{formatDuration(c.seconds)}</span>
          </button>
        ))}
      </div>

      {visible.length === 0 ? (
        <div className="empty-state">
          No sites match{query ? ` "${query}"` : ''}
          {activeFilter ? ` in ${activeFilter}` : ''}.{' '}
          <button
            className="ghost"
            onClick={() => {
              setQuery('');
              setFilter(null);
            }}
          >
            Clear filters
          </button>
        </div>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Domain</th>
              <th>Category</th>
              <th className="num">Time</th>
              <th className="num">Sessions</th>
              <th className="num">Avg/session</th>
              <th className="num">Daily limit</th>
              <th className="num" style={{ width: 150 }} />
            </tr>
          </thead>
          <tbody>
            {pageRows.map((d) => {
              const kids = paths[d.domain] || [];
              const isOpen = open.has(d.domain);
              const limit = limits[d.domain];
              const overToday = limit && d.todaySeconds >= limit * 60;
              return (
                <React.Fragment key={d.domain}>
                  <tr>
                    <td>
                      <span className="tdname">
                        <span className={`swatch tone-${toneOf(d.category, names)}`} />
                        <button
                          className="ghost"
                          onClick={() => toggle(d.domain)}
                          disabled={!kids.length}
                          title={kids.length ? 'Show page breakdown' : 'No breakdown'}
                        >
                          {kids.length ? (isOpen ? '▾' : '▸') : '·'}
                        </button>
                        <span>{d.domain}</span>
                      </span>
                    </td>
                    <td>
                      <select
                        className="catselect"
                        aria-label={`Category for ${d.domain}`}
                        value={d.category}
                        onChange={(e) => pickCategory(d.domain, e.target.value)}
                      >
                        <option value={UNCATEGORIZED}>{UNCATEGORIZED}</option>
                        {names.map((n) => (
                          <option key={n} value={n}>
                            {n}
                          </option>
                        ))}
                        <option value={NEW_CATEGORY}>New category…</option>
                      </select>
                    </td>
                    <td className="num mono">{formatDuration(d.seconds)}</td>
                    <td className="num mono">{d.sessions}</td>
                    <td className="num mono">
                      {formatDuration(d.sessions ? d.seconds / d.sessions : 0)}
                    </td>
                    <td className="num">
                      {editing === d.domain ? (
                        <input
                          type="number"
                          min="1"
                          max="1440"
                          autoFocus
                          style={{ width: 70 }}
                          value={draft}
                          onChange={(e) => setDraft(e.target.value)}
                          onBlur={() => commitEdit(d.domain)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') commitEdit(d.domain);
                            if (e.key === 'Escape') setEditing(null);
                          }}
                        />
                      ) : (
                        <button className="ghost" onClick={() => startEdit(d.domain)}>
                          {limit ? (
                            <span className={`badge${overToday ? ' over' : ''}`}>{limit} min</span>
                          ) : (
                            <span className="muted tiny">set</span>
                          )}
                        </button>
                      )}
                    </td>
                    <td className="num">
                      <span className="rowtools">
                        <button
                          className="ghost tiny"
                          onClick={() => onExclude(d.domain)}
                          title="Stop tracking this domain from now on"
                        >
                          Ignore
                        </button>
                        <button
                          className="ghost tiny danger"
                          onClick={() => onDelete(d.domain)}
                          title="Delete this domain's entire history"
                        >
                          Delete
                        </button>
                      </span>
                    </td>
                  </tr>
                  {isOpen &&
                    kids.map((k) => (
                      <tr className="sub" key={k.id}>
                        <td colSpan={2}>{k.path || '/'}</td>
                        <td className="num mono">{formatDuration(k.seconds)}</td>
                        <td className="num mono">{k.sessions}</td>
                        <td className="num mono">
                          {formatDuration(k.sessions ? k.seconds / k.sessions : 0)}
                        </td>
                        <td colSpan={2} />
                      </tr>
                    ))}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      )}

      {visible.length > 0 && (
        <nav className="pager" aria-label="Pages">
          <span className="muted tiny">
            {first + 1}–{first + pageRows.length} of {visible.length}
          </span>
          <label className="row tiny muted">
            Rows per page
            <select
              value={pageSize}
              aria-label="Rows per page"
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
            >
              {[10, 25, 50, 100].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <span className="pager-nav">
            <button onClick={() => setPage(1)} disabled={current === 1} aria-label="First page">
              «
            </button>
            <button
              onClick={() => setPage(current - 1)}
              disabled={current === 1}
              aria-label="Previous page"
            >
              ‹
            </button>
            <span className="tiny mono" aria-live="polite">
              Page {current} of {pageCount}
            </span>
            <button
              onClick={() => setPage(current + 1)}
              disabled={current === pageCount}
              aria-label="Next page"
            >
              ›
            </button>
            <button
              onClick={() => setPage(pageCount)}
              disabled={current === pageCount}
              aria-label="Last page"
            >
              »
            </button>
          </span>
        </nav>
      )}
    </>
  );
}
