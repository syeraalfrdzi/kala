import { useLayoutEffect, useState } from 'react';

/**
 * Track an element's pixel width. Charts draw at their real width instead of
 * scaling a fixed viewBox, so SVG text stays at its true font size however
 * narrow the card is.
 */
export default function useWidth(fallback = 620): [(el: HTMLElement | null) => void, number] {
  // A callback ref, so measuring starts whenever the element appears (a chart
  // may render an empty state first and mount its wrapper later).
  const [el, ref] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState(fallback);

  useLayoutEffect(() => {
    if (!el) return undefined;
    const measure = () => {
      const w = Math.floor(el.getBoundingClientRect().width);
      if (w > 0) setWidth(w);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);

  return [ref, width];
}
