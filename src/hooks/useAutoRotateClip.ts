import { useEffect, useRef } from 'react';
import { MAX_CLIP_DURATION_SEC } from '@/lib/audioLimits';

/**
 * Calls `rotate` once the live clip crosses `MAX_CLIP_DURATION_SEC`, so long
 * sessions are split for transcription. `rotate` ignores repeat calls while a
 * rotation is running.
 *
 * Polls the recorder's duration store (1 Hz) so the host doesn't re-render
 * every second. See plan 11.
 */
export function useAutoRotateClip(
  recorderStatus: string,
  getDurationSec: () => number,
  rotate: () => Promise<void>,
) {
  // The interval outlives many renders; it must call the latest closure.
  const rotateRef = useRef(rotate);
  useEffect(() => {
    rotateRef.current = rotate;
  });

  useEffect(() => {
    if (recorderStatus !== 'recording') return;
    const interval = setInterval(() => {
      if (getDurationSec() >= MAX_CLIP_DURATION_SEC) void rotateRef.current();
    }, 1000);
    return () => clearInterval(interval);
  }, [recorderStatus, getDurationSec]);
}
