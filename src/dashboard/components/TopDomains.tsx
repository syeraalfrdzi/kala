import React, { useState } from 'react';
import Tooltip from './Tooltip.tsx';
import type { TooltipData } from './Tooltip.tsx';
import { formatDuration } from '../../lib/time.ts';
import useWidth from './useWidth.ts';

const ROW_H = 34;
const BAR_H = 16;
const VALUE_W = 76;

export interface TopDomainRow {
  id?: string;
  domain: string;
  seconds: number;
  sessions: number;
  dim?: boolean;
}

interface TopDomainsProps {
  rows: TopDomainRow[];
  limit?: number;
}

/** Horizontal bars: magnitude compared across domains, one series. */
export default function TopDomains({ rows, limit = 8 }: TopDomainsProps) {
  const [tip, setTip] = useState<TooltipData | null>(null);
  const [wrapRef, width] = useWidth();
  const data = rows.slice(0, limit);
  const rest = rows.slice(limit);
  const other = rest.reduce((s, r) => s + r.seconds, 0);
  // Categorical colour slots run out at eight; the rest folds into "Other"
  // rather than getting a newly generated hue.
  const items =
    other > 0
      ? [
          ...data,
          {
            id: '__other',
            domain: `Other (${rest.length} sites)`,
            seconds: other,
            sessions: 0,
            dim: true
          }
        ]
      : data;

  const max = Math.max(1, ...items.map((d) => d.seconds));
  // The label column takes a third of the card, within sensible bounds.
  const LABEL_W = Math.round(Math.min(190, Math.max(110, width * 0.32)));
  const maxChars = Math.max(8, Math.floor((LABEL_W - 12) / 7.2));
  const height = items.length * ROW_H + 4;
  const plotW = Math.max(40, width - LABEL_W - VALUE_W);

  if (!items.length) {
    return <p className="muted tiny">No data in this range yet.</p>;
  }

  return (
    <div ref={wrapRef}>
      <svg
        className="chart"
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="Time per domain"
      >
        {items.map((d, i) => {
          const y = i * ROW_H;
          const w = Math.max(3, (d.seconds / max) * plotW);
          return (
            <g key={d.id}>
              <text className="axis label" x={LABEL_W - 10} y={y + BAR_H / 2 + 5} textAnchor="end">
                {d.domain.length > maxChars ? d.domain.slice(0, maxChars - 1) + '…' : d.domain}
              </text>
              <rect
                className="hit"
                x={LABEL_W}
                y={y - 3}
                width={plotW + VALUE_W}
                height={ROW_H - 2}
                onMouseMove={(e) =>
                  setTip({
                    x: e.clientX,
                    y: e.clientY,
                    title: d.domain,
                    body: `${formatDuration(d.seconds, { long: true })}${d.sessions ? ` · ${d.sessions} sessions` : ''}`
                  })
                }
                onMouseLeave={() => setTip(null)}
              />
              {/* 4px rounded end, anchored to the left baseline. */}
              <rect
                className={`mark${d.dim ? ' dim' : ''}`}
                x={LABEL_W}
                y={y}
                width={w}
                height={BAR_H}
                rx="4"
              />
              <text className="axis" x={LABEL_W + w + 8} y={y + BAR_H / 2 + 5}>
                {formatDuration(d.seconds)}
              </text>
            </g>
          );
        })}
      </svg>
      <Tooltip tip={tip} />
    </div>
  );
}
