import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useNotifications } from '@/contexts/NotificationsProvider';
import {
  blobToFloat32,
  transcribeFloat32Parallel,
  canUseAccurateModel,
  LOCAL_WHISPER_ACCURATE_MODEL,
  LOCAL_WHISPER_DEFAULT_MODEL,
  WhisperExhaustedError,
} from '@/services/ai/client/localWhisper';
import { findSpeechRangesML } from '@/lib/audio/vadML';
import { extractRanges } from '@/lib/audio/silenceTrim';
import { DEFAULT_VAD_OPTIONS } from '@/lib/audio/vad';
import { appendAiError } from '@/lib/debug/aiErrorLog';
import type { CapturedAudio } from '@/services/transcript/transcript';
import type { TranscriptOwner } from './useTranscript';
import type { Session, TranscriptChunk } from '@/types';

const LOCAL_CHUNK_SEC = 120; // 2-minute segments — each maps to a real audio timestamp

const RETRY_DELAY_MS = 3_000;
const MAX_AUTO_RETRIES = 1; // 1 auto-retry; after that surface error to user

export type T2Phase = 'idle' | 'transcribing' | 'retrying' | 'done' | 'error';

export interface BackgroundT2State {
  phase: T2Phase;
  progressLabel: string;
  retry: () => void;
}

/**
 * Local-first transcription pipeline for the background auto-pass.
 *
 * Pipeline: chunk audio at 2-min boundaries → VAD per chunk →
 * Whisper per chunk (parallel). Chunking preserves real timestamps so chunk i
 * always starts at i * LOCAL_CHUNK_SEC seconds. VAD runs per-chunk so any
 * residual silence within each bucket is still stripped.
 */
export async function transcribeWithLocalWhisper(
  blob: Blob,
  onProgress?: (msg: string) => void,
  signal?: AbortSignal,
  model = LOCAL_WHISPER_DEFAULT_MODEL,
): Promise<{ ok: true; text: string; chunks: TranscriptChunk[] } | { ok: false; error: string }> {
  const SR = 16000;

  if (signal?.aborted) return { ok: false, error: 'Aborted.' };

  onProgress?.('Decoding audio…');
  const samples = await blobToFloat32(blob);

  if (signal?.aborted) return { ok: false, error: 'Aborted.' };

  if (samples.length < SR * 0.5) {
    return { ok: false, error: 'Audio too short.' };
  }

  const chunkLen = SR * LOCAL_CHUNK_SEC;
  const numChunks = Math.ceil(samples.length / chunkLen);

  onProgress?.('Detecting speech…');
  const speechChunks: { startSec: number; audio: Float32Array }[] = [];
  for (let i = 0; i < numChunks; i++) {
    if (signal?.aborted) return { ok: false, error: 'Aborted.' };
    const startSample = i * chunkLen;
    const chunkAudio = samples.subarray(
      startSample,
      Math.min(startSample + chunkLen, samples.length),
    );
    const startSec = i * LOCAL_CHUNK_SEC;

    let speech: Float32Array;
    try {
      const ranges = await findSpeechRangesML(chunkAudio, SR, DEFAULT_VAD_OPTIONS);
      speech = ranges.length > 0 ? extractRanges(chunkAudio, SR, ranges) : chunkAudio.slice();
    } catch {
      speech = chunkAudio.slice();
    }

    if (speech.length >= SR * 0.5) {
      speechChunks.push({ startSec, audio: speech });
    }
  }

  if (speechChunks.length === 0) {
    return { ok: false, error: 'No speech detected in audio.' };
  }

  const label = (n: number, total: number) =>
    total > 1 ? `Transcribing ${n}/${total} chunks…` : 'Transcribing…';
  onProgress?.(label(0, speechChunks.length));

  const texts = await transcribeFloat32Parallel(
    speechChunks.map((c) => c.audio),
    model,
    (done, total, status) => {
      onProgress?.(status ?? label(done, total));
    },
    signal,
  );

  if (signal?.aborted) return { ok: false, error: 'Aborted.' };

  const chunks: TranscriptChunk[] = speechChunks
    .map((c, i) => ({ startSec: c.startSec, text: (texts[i] ?? '').trim() }))
    .filter((c) => c.text);

  if (chunks.length === 0) {
    return { ok: false, error: 'Whisper returned no text.' };
  }

  return { ok: true, text: chunks.map((c) => c.text).join(' '), chunks };
}

interface Params {
  session: Session | undefined;
  patchSession: (patch: Partial<Session>) => void;
  /** The combined audio of the last Capture end. */
  audio: CapturedAudio | null;
  land: TranscriptOwner['land'];
  /** The "Higher accuracy" setting. Ignored on devices that cannot run it. */
  accurate: boolean;
}

/**
 * Automatically transcribes the combined session audio using local Whisper
 * once a Capture end has produced it — no user action required.
 *
 * Runs at session level (one pass on the full combined clip) rather than
 * per-clip. The result is reported as Tier 2 through `land`, which decides
 * whether it becomes the Transcript. Cloud (Nova) transcription is a separate
 * explicit action handled by useTranscriptSource.
 *
 * Resets and re-runs whenever `audio` changes (new clip added).
 */
export function useBackgroundTranscription({
  session,
  patchSession,
  audio,
  land,
  accurate,
}: Params): BackgroundT2State {
  const { addNotification } = useNotifications();
  const sessionRef = useRef(session);
  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  const [phase, setPhase] = useState<T2Phase>('idle');
  const [progressLabel, setProgressLabel] = useState('');

  const hasRunRef = useRef(false);
  const retryCountRef = useRef(0);
  // Set once the accurate model fails, so retries go straight to the standard one.
  const accurateFailedRef = useRef(false);
  // Tracks the AbortController for the in-flight pass so a blob change or
  // unmount can cancel it before a new pass starts.
  const abortRef = useRef<AbortController | null>(null);
  // Bumped by retry timers to re-trigger the effect after each backoff period.
  const [retryTick, setRetryTick] = useState(0);

  // Reset run-guards whenever the combined audio changes so T2 re-runs
  // automatically after the user adds new clips.
  // Aborting first cancels any pass tied to the previous blob; this reset effect
  // runs before the main effect on the same change, so abort-then-recreate is the
  // correct sequence. Phase transitions are driven by the main effect below.
  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    hasRunRef.current = false;
    retryCountRef.current = 0;
    accurateFailedRef.current = false;
  }, [audio]);

  // Abort any in-flight pass on unmount so no post-unmount setState occurs.
  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    if (!session || !audio || hasRunRef.current) return;

    hasRunRef.current = true;
    setPhase('transcribing');
    setProgressLabel('');

    const controller = new AbortController();
    abortRef.current = controller;

    const run = (model?: string) =>
      transcribeWithLocalWhisper(
        audio.blob,
        (msg) => setProgressLabel(msg),
        controller.signal,
        model,
      );
    const pass =
      accurate && !accurateFailedRef.current && canUseAccurateModel()
        ? run(LOCAL_WHISPER_ACCURATE_MODEL).catch((err) => {
            if (controller.signal.aborted) throw err;
            accurateFailedRef.current = true;
            const message =
              'The higher accuracy model could not run, so the standard one was used.';
            // The session page has no notification bell, so toast it as well.
            toast.warning(message);
            addNotification('warning', message);
            return run();
          })
        : run();

    pass
      .then((result) => {
        // Pass was superseded (blob changed) or the hook unmounted — drop it
        // so no stale land/patchSession/setPhase write occurs.
        if (controller.signal.aborted) return;
        if (result.ok) {
          land({ tier: 't2', text: result.text, audio });
          setPhase('done');
        } else if (result.error !== 'Aborted.') {
          // Content error (no speech, too short) — notify and treat as done
          addNotification(
            'warning',
            'Automatic transcription found no usable audio. Use Improve with AI to retry with cloud.',
          );
          patchSession({
            aiErrors: appendAiError(sessionRef.current?.aiErrors, {
              call: 'transcribe-local',
              kind: 'empty',
              detail: `Local Whisper produced no usable transcript: ${result.error}`,
            }),
          });
          setPhase('done');
        } else {
          setPhase('done');
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        if (err instanceof WhisperExhaustedError) {
          setPhase('error');
          setProgressLabel('');
          // WhisperExhaustedError == the local model failed to load (R2→HF
          // fetch + worker init exhausted), so this is a model-fetch failure.
          patchSession({
            aiErrors: appendAiError(sessionRef.current?.aiErrors, {
              call: 'model-fetch',
              kind: 'network',
              detail: 'Local Whisper model failed to load (R2→HuggingFace fetch exhausted).',
            }),
          });
          return;
        }
        const retries = retryCountRef.current + 1;
        if (retries <= MAX_AUTO_RETRIES) {
          retryCountRef.current = retries;
          hasRunRef.current = false;
          setPhase('retrying');
          setProgressLabel('Retrying…');
          setTimeout(() => setRetryTick((t) => t + 1), RETRY_DELAY_MS);
        } else {
          setPhase('error');
          setProgressLabel('');
          patchSession({
            aiErrors: appendAiError(sessionRef.current?.aiErrors, {
              call: 'transcribe-local',
              kind: 'parse',
              detail: `Local Whisper failed after auto-retry: ${(err as Error).message}`,
            }),
          });
        }
      });

    // addNotification is stable; land / patchSession read or merge into the
    // latest session — safe to omit. retryTick re-triggers after each backoff period.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audio, retryTick]);

  const retry = useCallback(() => {
    retryCountRef.current = 0;
    hasRunRef.current = false;
    setRetryTick((t) => t + 1);
  }, []);

  return { phase, progressLabel, retry };
}
