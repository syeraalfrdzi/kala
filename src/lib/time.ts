// Date and duration helpers. All dates use the user's local time rather than
// UTC, so "today" matches their wall clock.

export function dateKey(ts: number = Date.now()): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function hourOf(ts: number = Date.now()): number {
  return new Date(ts).getHours();
}

/** The last n dates, oldest first. */
export function lastNDates(n: number, from: number = Date.now()): string[] {
  const out: string[] = [];
  const base = new Date(from);
  base.setHours(12, 0, 0, 0); // avoid DST drift
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(base);
    d.setDate(d.getDate() - i);
    out.push(dateKey(d.getTime()));
  }
  return out;
}

/** 3725 -> "1h 2m". Compact, for tables and tiles. */
export function formatDuration(
  seconds: number | null | undefined,
  { long = false }: { long?: boolean } = {}
): string {
  const s = Math.max(0, Math.round(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (long) {
    if (h) return m ? `${h} hr ${m} min` : `${h} hr`;
    if (m) return sec ? `${m} min ${sec} sec` : `${m} min`;
    return `${sec} sec`;
  }
  if (h) return m ? `${h}h ${m}m` : `${h}h`;
  if (m) return sec ? `${m}m ${sec}s` : `${m}m`;
  return `${sec}s`;
}

/** Hour label for chart axes: 0 -> "00". */
export function formatHour(h: number): string {
  return String(h).padStart(2, '0');
}

export function formatDateLabel(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
