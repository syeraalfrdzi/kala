import React, { useState, useRef } from 'react';
import Tooltip from './Tooltip.tsx';
import type { TooltipData } from './Tooltip.tsx';
import { formatDuration, formatDateLabel } from '../../lib/time.ts';
import useWidth from './useWidth.ts';

export interface TrendPoint {
  date: string;
  seconds: number;
}

/** Daily trend line with a crosshair. One series, so no legend. */
export default function TrendChart({ series }: { series: TrendPoint[] }) {
  const [tip, setTip] = useState<TooltipData | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [wrapRef, W] = useWidth(960);

  // "All time" on an empty database has no days at all, and a path cannot
  // be drawn through zero points.
  if (!series.length) return <div className="empty-state">No data in this range.</div>;

  const H = 240,
    PAD_L = 58,
    PAD_R = 12,
    PAD_B = 28,
    PAD_T = 12;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_B - PAD_T;
  const rawMax = Math.max(60, ...series.map((d) => d.seconds));
  // Round the scale to tidy steps so axis labels read cleanly
  // ("45m", not "41m 5s").
  const step = rawMax > 7200 ? 1800 : rawMax > 1800 ? 600 : 300;
  const max = Math.ceil(rawMax / step) * step;
  const n = series.length;
  const xOf = (i: number) => PAD_L + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const yOf = (v: number) => PAD_T + plotH - (v / max) * plotH;

  const line = series.map((d, i) => `${i ? 'L' : 'M'}${xOf(i)},${yOf(d.seconds)}`).join(' ');
  const area = `${line} L${xOf(n - 1)},${PAD_T + plotH} L${xOf(0)},${PAD_T + plotH} Z`;
  const avg = series.reduce((s, d) => s + d.seconds, 0) / Math.max(1, n);

  function onMove(e: React.MouseEvent<SVGSVGElement>) {
    const rect = svgRef.current!.getBoundingClientRect();
    const rel = ((e.clientX - rect.left) / rect.width) * W;
    const i = Math.max(0, Math.min(n - 1, Math.round(((rel - PAD_L) / plotW) * (n - 1))));
    setHover(i);
    setTip({
      x: e.clientX,
      y: e.clientY,
      title: formatDateLabel(series[i].date),
      body: formatDuration(series[i].seconds, { long: true })
    });
  }

  return (
    <div ref={wrapRef}>
      <svg
        ref={svgRef}
        className="chart"
        width={W}
        height={H}
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label="Total time per day"
        onMouseMove={onMove}
        onMouseLeave={() => {
          setHover(null);
          setTip(null);
        }}
      >
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line
              className="gridline"
              x1={PAD_L}
              y1={yOf(max * f)}
              x2={W - PAD_R}
              y2={yOf(max * f)}
            />
            <text className="axis" x={PAD_L - 8} y={yOf(max * f) + 4} textAnchor="end">
              {formatDuration(max * f)}
            </text>
          </g>
        ))}

        <path d={area} fill="var(--series-1)" opacity=".10" />
        <path
          d={line}
          fill="none"
          stroke="var(--series-1)"
          strokeWidth="2"
          strokeLinejoin="round"
          strokeLinecap="round"
        />

        {/* The average as a quiet reference line, not a second series. */}
        <line
          x1={PAD_L}
          y1={yOf(avg)}
          x2={W - PAD_R}
          y2={yOf(avg)}
          stroke="var(--text-tertiary)"
          strokeWidth="1"
          strokeDasharray="3 4"
        />
        <text className="axis note" x={W - PAD_R - 4} y={yOf(avg) - 7} textAnchor="end">
          average {formatDuration(avg)}
        </text>

        {hover != null && (
          <line
            x1={xOf(hover)}
            y1={PAD_T}
            x2={xOf(hover)}
            y2={PAD_T + plotH}
            stroke="var(--border-strong)"
            strokeWidth="1"
          />
        )}
        {series.map(
          (d, i) =>
            (n <= 14 || i === hover) && (
              <circle
                key={d.date}
                cx={xOf(i)}
                cy={yOf(d.seconds)}
                r={i === hover ? 5 : 4}
                fill="var(--series-1)"
                stroke="var(--surface-1)"
                strokeWidth="2"
              />
            )
        )}

        {series.map(
          (d, i) =>
            (i === 0 || i === n - 1 || n <= 8) && (
              <text
                key={'x' + d.date}
                className="axis"
                x={xOf(i)}
                y={H - 7}
                textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}
              >
                {formatDateLabel(d.date)}
              </text>
            )
        )}
      </svg>
      <Tooltip tip={tip} />
    </div>
  );
}
