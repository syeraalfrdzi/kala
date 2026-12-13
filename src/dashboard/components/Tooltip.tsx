import React from 'react';

export interface TooltipData {
  x: number;
  y: number;
  title: string;
  body: string;
}

/** Tooltip follows the cursor, clamped so it never leaves the viewport. */
export default function Tooltip({ tip }: { tip: TooltipData | null }) {
  if (!tip) return null;
  const x = Math.min(tip.x + 14, window.innerWidth - 190);
  const y = Math.max(8, tip.y - 44);
  return (
    <div className="tip" style={{ left: x, top: y }}>
      <b>{tip.title}</b>
      <br />
      {tip.body}
    </div>
  );
}
