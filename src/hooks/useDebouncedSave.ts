import { useCallback, useEffect, useRef } from 'react';

/**
 * Debounced save that is flushed when the tab is hidden or closed. `save` returns
 * its promise so a close during async encryption can still prompt; returning
 * nothing means there is nothing to wait for.
 */
export function useDebouncedSave<T>(
  save: (data: T) => Promise<unknown> | void,
  delayMs = 300,
): (next: T) => void {
  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  }, [save]);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const waitingRef = useRef<{ data: T } | null>(null);
  const inFlightRef = useRef(0);

  const flush = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    const waiting = waitingRef.current;
    if (!waiting) return;
    waitingRef.current = null;
    const result = saveRef.current(waiting.data);
    if (!result) return;
    inFlightRef.current += 1;
    const done = () => {
      inFlightRef.current -= 1;
    };
    result.then(done, done);
  }, []);

  const schedule = useCallback(
    (next: T) => {
      if (timerRef.current) clearTimeout(timerRef.current);
      waitingRef.current = { data: next };
      timerRef.current = setTimeout(flush, delayMs);
    },
    [delayMs, flush],
  );

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      flush();
      if (inFlightRef.current > 0) e.preventDefault();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('beforeunload', onBeforeUnload);
      // Drop, never flush: unmount can follow a vault lock or profile switch (plaintext / wrong key).
      if (timerRef.current) clearTimeout(timerRef.current);
      waitingRef.current = null;
    };
  }, [flush]);

  return schedule;
}
