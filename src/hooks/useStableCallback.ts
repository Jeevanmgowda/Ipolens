'use client';

import { useCallback, useInsertionEffect, useRef } from 'react';

/**
 * A function with a stable identity that always calls the latest `fn`. Lets a parent pass event
 * handlers to a memoized child (e.g. the IPO card list) without making it re-render every time.
 */
export function useStableCallback<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn);
  useInsertionEffect(() => {
    ref.current = fn;
  });
  return useCallback((...args: A) => ref.current(...args), []);
}
