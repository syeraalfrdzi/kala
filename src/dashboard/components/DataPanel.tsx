import React, { useCallback, useEffect, useRef, useState } from 'react';
import { exportAll, importAll, clearAll, getAllRows } from '../../lib/db.ts';
import type { ImportMode, Settings, SettingsChange } from '../../lib/db.ts';
import { send } from '../../lib/messages.ts';
import { dateKey, formatDuration } from '../../lib/time.ts';
import { useDialog } from '../../ui/Dialog.tsx';

function download(filename: string, text: string, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Choices for "Delete old data automatically", in days. */
const RETENTION: [number, string][] = [
  [30, '30 days'],
  [90, '90 days'],
  [365, '1 year']
];

interface DataPanelProps {
  settings: Settings;
  onChange: (change: SettingsChange) => Promise<void>;
  onReload: () => void;
}

export default function DataPanel({ settings, onChange, onReload }: DataPanelProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState('');
  const [stats, setStats] = useState({ rows: '…', domains: '…', since: '…' });
  const ask = useDialog();

  // About the whole database, whatever range is selected. Reading all of it
  // gets slower as the history grows, so only this tab does it.
  const loadStats = useCallback(async () => {
    const rows = await getAllRows();
    const domainRows = rows.filter((r) => r.level === 'domain');
    setStats({
      rows: String(rows.length),
      domains: String(new Set(domainRows.map((r) => r.domain)).size),
      since: domainRows.map((r) => r.date).sort()[0] || '—'
    });
  }, []);
  useEffect(() => {
    loadStats();
  }, [loadStats]);

  const reload = () => {
    onReload();
    loadStats();
  };

  async function doExportJson() {
    download(`kala-${dateKey()}.json`, JSON.stringify(await exportAll(), null, 2));
    setStatus('JSON file downloaded. Keep this as your backup.');
  }

  async function doExportCsv() {
    const rows = await getAllRows();
    const head = 'date,level,domain,path,seconds,time,sessions\n';
    const body = rows
      .sort((a, b) => a.date.localeCompare(b.date) || a.domain.localeCompare(b.domain))
      .map((r) =>
        [r.date, r.level, r.domain, r.path || '', r.seconds, formatDuration(r.seconds), r.sessions]
          .map((v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v))
          .join(',')
      )
      .join('\n');
    download(`kala-${dateKey()}.csv`, head + body, 'text/csv');
    setStatus('CSV file downloaded.');
  }

  async function doImport(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const payload: { rows?: unknown } | null = JSON.parse(await file.text());
      const mode = await ask<ImportMode>({
        title: 'Import this file?',
        body: (
          <>
            <p>
              <b>{file.name}</b> holds {Array.isArray(payload?.rows) ? payload.rows.length : 0}{' '}
              rows.
            </p>
            <p>
              Merge adds its time onto what is already stored. Replace deletes everything stored
              now, settings included, and keeps only the file.
            </p>
          </>
        ),
        buttons: [
          { label: 'Merge', value: 'merge' },
          { label: 'Replace everything', value: 'replace', tone: 'danger' }
        ]
      });
      if (!mode) {
        setStatus('Import cancelled.');
        return;
      }
      const n = await importAll(payload, mode);
      // The file's settings are in place now; the worker still runs on the old ones.
      if (mode === 'replace') await send({ type: 'settingsChanged' });
      setStatus(`${n} rows imported (${mode === 'merge' ? 'merged' : 'replaced'}).`);
      reload();
    } catch (err) {
      setStatus(`Import failed: ${(err as Error).message}`);
    } finally {
      e.target.value = '';
    }
  }

  async function changeRetention(days: number) {
    const current = settings.retentionDays;
    // The worker deletes as soon as this is saved. A longer period, or
    // "Keep forever", has nothing to delete and needs no question.
    if (days && (!current || days < current)) {
      const ok = await ask({
        title: `Delete history older than ${RETENTION.find(([n]) => n === days)![1]}?`,
        body: 'It is deleted now, and from then on once a day. This cannot be undone.',
        confirmLabel: 'Delete old data',
        tone: 'danger'
      });
      if (!ok) return;
    }
    await onChange({ retentionDays: days });
    reload();
  }

  async function doClear() {
    const ok = await ask({
      title: 'Delete the entire history?',
      body: 'Every recorded site and page is removed. Settings are kept. This cannot be undone.',
      confirmLabel: 'Delete everything',
      tone: 'danger'
    });
    if (!ok) return;
    await clearAll();
    setStatus('Entire history deleted.');
    reload();
  }

  return (
    <div className="stack">
      <section className="card">
        <h3 className="chart-title">Where your data lives</h3>
        <p className="chart-caveat">
          All of it in this browser's IndexedDB. No server, no account, nothing sent anywhere. The
          honest consequence: wiping the browser profile wipes the data, so a periodic export is
          your only backup.
        </p>
        <div className="row tiny muted">
          <span>{stats.rows} rows</span>·<span>{stats.domains} domains</span>·
          <span>since {stats.since}</span>
        </div>
      </section>

      <section className="card">
        <h3 className="chart-title">Backup &amp; transfer</h3>
        <p className="chart-caveat">
          JSON can be imported back, including on another computer. CSV is for working with the
          numbers in a spreadsheet.
        </p>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <button className="primary" onClick={doExportJson}>
            Export JSON
          </button>
          <button onClick={doExportCsv}>Export CSV</button>
          <button onClick={() => fileRef.current!.click()}>Import JSON</button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            onChange={doImport}
            style={{ display: 'none' }}
          />
        </div>
        {status && (
          <p className="tiny muted" style={{ marginBottom: 0, marginTop: 12 }}>
            {status}
          </p>
        )}
      </section>

      <section className="card">
        <h3 className="chart-title">Automatic cleanup</h3>
        <div className="field" style={{ marginBottom: 0 }}>
          <label htmlFor="retention">Delete old data automatically</label>
          <div className="row">
            <select
              id="retention"
              value={settings.retentionDays}
              onChange={(e) => changeRetention(Number(e.target.value))}
            >
              <option value={0}>Keep forever</option>
              {RETENTION.map(([days, label]) => (
                <option key={days} value={days}>
                  Older than {label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      <section className="card danger-zone">
        <h3 className="chart-title">Delete everything</h3>
        <p className="chart-caveat">
          Clears the entire history. Settings and the ignore list are kept.
        </p>
        <button className="danger" onClick={doClear}>
          Delete entire history
        </button>
      </section>
    </div>
  );
}
