'use client';

import { useCallback, useState } from 'react';

/**
 * Tracks an element's content width (padding excluded) with a ResizeObserver.
 * Returns a callback ref, so it keeps working when the element mounts late
 * (e.g. a chart that only renders once its data arrives). Width is 0 until measured.
 */
export function useElementWidth<T extends HTMLElement = HTMLDivElement>(): [(el: T | null) => (() => void) | undefined, number] {
  const [width, setWidth] = useState(0);

  const ref = useCallback((el: T | null) => {
    if (!el) return undefined;
    const observer = new ResizeObserver((entries) => {
      const next = Math.floor(entries[0]?.contentRect.width ?? 0);
      setWidth((prev) => (prev === next ? prev : next));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return [ref, width];
}
