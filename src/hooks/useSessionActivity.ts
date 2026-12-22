import { useCallback, useMemo, useRef } from 'react';
import { toast } from 'sonner';

type Activity = 'mic' | 'finishing' | 'ai';
export type SessionAction = 'finalize' | 'reset' | 'generate';

const FINISHING = 'Still finishing the last recording — try again in a moment.';

/** What each action must wait for, checked in order. Reset does not wait for AI: it ends the run. */
const WAITS: Record<SessionAction, [Activity, string][]> = {
  finalize: [
    ['finishing', FINISHING],
    ['ai', 'Wait for recording, transcription, or generation to finish before finalizing.'],
    ['mic', 'Wait for recording, transcription, or generation to finish before finalizing.'],
  ],
  reset: [
    ['mic', 'Stop recording before resetting the session.'],
    ['finishing', FINISHING],
  ],
  generate: [['finishing', FINISHING]],
};

/** The one answer to "is this session still being written?". */
export function useSessionActivity({ mic, finishing, ai }: Record<Activity, boolean>) {
  const runRef = useRef(new AbortController());

  /** True (with a toast) when the action has to wait. */
  const refuse = useCallback(
    (action: SessionAction) => {
      const active = { mic, finishing, ai };
      const wait = WAITS[action].find(([activity]) => active[activity]);
      if (wait) toast.error(wait[1]);
      return !!wait;
    },
    [mic, finishing, ai],
  );

  /** An AI call takes this when it starts; once aborted, its result no longer counts. */
  const runSignal = useCallback(() => runRef.current.signal, []);

  const endRuns = useCallback(() => {
    runRef.current.abort();
    runRef.current = new AbortController();
  }, []);

  return useMemo(() => ({ refuse, runSignal, endRuns }), [refuse, runSignal, endRuns]);
}
