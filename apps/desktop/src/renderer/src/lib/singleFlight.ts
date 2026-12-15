import { useCallback, useRef, useState } from 'react';

/** Wraps `fn` so that a call made while the previous one is still running is dropped (a double click or a double Enter
 * creates one item, not two). The flag is synchronous, so it holds even before React re-renders the disabled button. */
export function singleFlight<A extends unknown[]>(fn: (...args: A) => Promise<unknown>, onChange?: (running: boolean) => void): (...args: A) => Promise<void> {
  let running = false;
  return async (...args: A) => {
    if (running) return;
    running = true;
    onChange?.(true);
    try {
      await fn(...args);
    } finally {
      running = false;
      onChange?.(false);
    }
  };
}

/** `singleFlight` for a component: the guarded function and whether it is running (for `busy` / `disabled`). The latest
 * `fn` is always called, so it may close over fresh state. */
export function useSingleFlight<A extends unknown[]>(fn: (...args: A) => Promise<unknown>): [(...args: A) => Promise<void>, boolean] {
  const [busy, setBusy] = useState(false);
  const latest = useRef(fn);
  latest.current = fn;
  const guarded = useRef<((...args: A) => Promise<void>) | null>(null);
  guarded.current ??= singleFlight((...args: A) => latest.current(...args), setBusy);
  const run = useCallback((...args: A) => (guarded.current as (...args: A) => Promise<void>)(...args), []);
  return [run, busy];
}
