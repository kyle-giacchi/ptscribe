import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { audioRepository } from '@/services/AudioRepository';
import type { Session, SessionClip } from '@/types';

type Outcome = 'recovered' | 'nothing' | 'stuck';

const NOTHING_MESSAGE = 'Recording was interrupted before any audio could be saved.';
const STUCK_MESSAGE =
  'The audio is still on this device but could not be saved. Free up storage, then reopen this session.';

// Module-level so leaving and reopening the session can't run a second recovery
// of the same clip while the first is still going.
const inFlight = new Set<string>();

async function recoverClip(clipId: string): Promise<Outcome> {
  try {
    // A complete saved blob beats rebuilding from chunks.
    const saved = await audioRepository.load(clipId);
    if (!saved?.size) {
      const chunks = await audioRepository.loadChunks(clipId);
      if (chunks.length === 0) return 'nothing';
      const type = await audioRepository.loadChunkMime(clipId);
      await audioRepository.save(clipId, new Blob(chunks, { type }));
    }
  } catch (err) {
    if (import.meta.env.DEV) {
      console.error(`[useAudioRecovery] Recovery failed for clip ${clipId}:`, err);
    }
    return 'stuck';
  }
  // The audio is safe by now; leftover chunks are only wasted space.
  await audioRepository.clearChunks(clipId).catch(() => {});
  return 'recovered';
}

const plural = (n: number) => `${n} clip${n === 1 ? '' : 's'}`;

export function useAudioRecovery(
  sessionId: string,
  session: Session | undefined,
  patchClips: (mapper: (clips: SessionClip[]) => SessionClip[]) => void,
) {
  const recoveryRanRef = useRef(false);
  useEffect(() => {
    if (recoveryRanRef.current || !session) return;
    recoveryRanRef.current = true;
    // Snapshot at mount: a clip recorded from here on is never in this list.
    const targets = session.clips.filter(
      (c) => (c.status === 'pending' || c.status === 'failed') && !inFlight.has(c.id),
    );
    if (targets.length === 0) return;
    for (const c of targets) inFlight.add(c.id);

    // Deliberately not cancelled on unmount: patchClips is a functional update on
    // the app-level provider, so the result is written even if the page is gone.
    (async () => {
      const patches = new Map<string, Partial<SessionClip>>();
      const counts = { recovered: 0, nothing: 0, stuck: 0 };
      for (const clip of targets) {
        const outcome = await recoverClip(clip.id);
        // Already reported as failed and still nothing to get: leave it alone.
        if (outcome === 'nothing' && clip.status === 'failed') continue;
        counts[outcome] += 1;
        patches.set(
          clip.id,
          outcome === 'recovered'
            ? { status: 'ready', errorMessage: undefined }
            : {
                status: 'failed',
                errorMessage: outcome === 'stuck' ? STUCK_MESSAGE : NOTHING_MESSAGE,
              },
        );
      }

      if (patches.size > 0) {
        patchClips((clips) =>
          clips.map((c) => {
            const patch = patches.get(c.id);
            if (!patch || (c.status !== 'pending' && c.status !== 'failed')) return c;
            return { ...c, ...patch, updatedAt: Date.now() };
          }),
        );
      }
      for (const c of targets) inFlight.delete(c.id);

      if (counts.recovered > 0)
        toast.success(
          `Recovered ${counts.recovered} interrupted clip${counts.recovered === 1 ? '' : 's'}.`,
        );
      if (counts.nothing > 0) toast.error(`${plural(counts.nothing)} could not be recovered.`);
      if (counts.stuck > 0) toast.error(`${plural(counts.stuck)} not saved. ${STUCK_MESSAGE}`);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);
}
