import React, { useState } from 'react';
import Tooltip from './Tooltip.tsx';
import type { TooltipData } from './Tooltip.tsx';
import { formatDuration, formatHour } from '../../lib/time.ts';
import useWidth from './useWidth.ts';

/** The 24-hour distribution: when the time actually goes. */
export default function HourChart({ byHour }: { byHour: number[] }) {
  const [tip, setTip] = useState<TooltipData | null>(null);
  const [wrapRef, W] = useWidth();
  const max = Math.max(1, ...byHour);
  const H = 190,
    PAD_B = 26,
    PAD_T = 22;
  const plotH = H - PAD_B - PAD_T;
  const slot = W / 24;
  const barW = Math.max(2, slot - 4); // a 2px gap on each side between bars
  const peak = byHour.indexOf(Math.max(...byHour));

  return (
    <div ref={wrapRef}>
      <svg
        className="chart"
        width={W}
        height={H}
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label="Time by hour"
      >
        <line className="gridline" x1="0" y1={H - PAD_B} x2={W} y2={H - PAD_B} />
        {byHour.map((v, h) => {
          const bh = v > 0 ? Math.max(3, (v / max) * plotH) : 0;
          const x = h * slot + 2;
          const y = H - PAD_B - bh;
          return (
            <g key={h}>
              <rect
                className="hit"
                x={h * slot}
                y={PAD_T}
                width={slot}
                height={plotH}
                onMouseMove={(e) =>
                  setTip({
                    x: e.clientX,
                    y: e.clientY,
                    title: `${formatHour(h)}:00 – ${formatHour((h + 1) % 24)}:00`,
                    body: v > 0 ? formatDuration(v, { long: true }) : 'no activity'
                  })
                }
                onMouseLeave={() => setTip(null)}
              />
              {bh > 0 && (
                <rect
                  className={`mark${v === max ? '' : ''}`}
                  x={x}
                  y={y}
                  width={barW}
                  height={bh}
                  rx="4"
                />
              )}
            </g>
          );
        })}
        {[0, 6, 12, 18, 23].map((h) => (
          <text key={h} className="axis" x={h * slot + slot / 2} y={H - 7} textAnchor="middle">
            {formatHour(h)}
          </text>
        ))}
        {max > 0 && (
          <text
            className="axis"
            x={Math.min(W - 30, Math.max(30, peak * slot + slot / 2))}
            y={PAD_T - 7}
            textAnchor="middle"
          >
            {formatDuration(byHour[peak])}
          </text>
        )}
      </svg>
      <Tooltip tip={tip} />
    </div>
  );
}
