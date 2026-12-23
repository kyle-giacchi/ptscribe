import { useCallback } from 'react';
import type { Dispatch } from 'react';
import { toast } from 'sonner';
import { transcribeWithCloudflare } from '@/services/ai/client/cloudflare';
import { AiCallError, friendlyAiError } from '@/services/ai/errors';
import { appendAiError } from '@/lib/debug/aiErrorLog';
import { runAiCall } from './ai/runAiCall';
import { speedUpAudio, type SpeedFactor } from '@/lib/audio/timeStretch';
import { isDemoMode } from '@/lib/demoMode';
import { useBackgroundTranscription } from './useBackgroundTranscription';
import type { BackgroundT2State } from './useBackgroundTranscription';
import type { TranscriptOwner } from './useTranscript';
import type { useActionGuard } from './useActionGuard';
import type { SessionMachineAction } from './sessionMachine/types';
import { MAX_TRANSCRIBES_PER_SESSION } from '@/types';
import type { Session, Settings } from '@/types';
import { audioRepository } from '@/services/AudioRepository';
import { runCaptureEnd } from '@/services/capture/runCaptureEnd';

export interface UseTranscriptSourceParams {
  session: Session | undefined;
  transcript: TranscriptOwner;
  settings: Settings;
  patchSession: (patch: Partial<Session>) => void;
  dispatch: Dispatch<SessionMachineAction>;
  checkActionGuard: ReturnType<typeof useActionGuard>['checkActionGuard'];
  recordAction: ReturnType<typeof useActionGuard>['recordAction'];
  runSignal: () => AbortSignal;
}

interface TranscriptSourceResult {
  backgroundT2: BackgroundT2State;
  runT3: (_clipId?: string) => Promise<void>;
  revertToLocal: () => void;
  clearTranscribeAiError: () => void;
}

/**
 * Runs the whole-visit transcription passes and reports their text to
 * `useTranscript`, which owns the Transcript:
 *   - T2: auto-fires local Whisper when a Capture end has produced audio
 *   - T3: cloud Nova on explicit user action ("Improve with AI")
 *   - Revert: falls back to T2 → T1
 *
 * T2 status lives solely in backgroundT2.phase (useBackgroundTranscription) —
 * read it directly rather than a reducer mirror.
 */
export function useTranscriptSource({
  session,
  transcript,
  settings,
  patchSession,
  dispatch,
  checkActionGuard,
  recordAction,
  runSignal,
}: UseTranscriptSourceParams): TranscriptSourceResult {
  const backgroundT2 = useBackgroundTranscription({
    session,
    patchSession,
    audio: transcript.audio,
    land: transcript.land,
    accurate: settings.session.accurateTranscription ?? false,
  });

  const runT3 = useCallback(
    async (_clipId?: string) => {
      // Demo-mode hard rule: cloud Nova is unreachable. This guard wins before any
      // session/blob check so a demo build can never bill Nova. See CLAUDE.md hard rules.
      if (isDemoMode()) {
        toast.error('Cloud transcription is disabled in demo mode.');
        return;
      }
      if (!session) return;
      const { audio } = transcript;
      if (!audio) {
        toast.error('No audio to transcribe yet. Record or upload audio first.');
        return;
      }

      // Lifetime cap is session-backed (persisted) so it survives reload, Revert,
      // and Unlock. CONTEXT.md §Cloud-transcription cap. Absent count reads as 0.
      const spent = session.cloudTranscribeCount ?? 0;
      if (spent >= MAX_TRANSCRIBES_PER_SESSION) {
        toast.error('Cloud transcription was already used for this session.');
        return;
      }
      // checkActionGuard now enforces only the 3-second cooldown for transcription.
      const guard = checkActionGuard('transcribe');
      if (!guard.allowed) {
        toast.error(guard.reason);
        return;
      }

      // The combined audio may hold a clip deleted since it was built.
      const left = session.clips.filter((c) => audio.clipIds.includes(c.id));
      const holdsDeleted = left.length < audio.clipIds.length;
      if (holdsDeleted && left.length === 0) {
        toast.error('That audio was deleted. Record or upload audio first.');
        return;
      }

      // transcribe/start flips transcribe.phase to 'transcribing' — the
      // machine's busy selector derives from it; no separate busy setter.
      await runAiCall({
        session,
        dispatch,
        patchSession,
        startActions: [{ type: 'transcribe/start' }],
        busyStatus: 'transcribing',
        errorStatus: 'draft',
        runSignal: runSignal(),
        spentPatch: { cloudTranscribeCount: spent + 1 },
        execute: async (signal) => {
          // Apply speed-up to the combined silenced blob if enabled.
          // Speed-up is generated on demand — never pre-computed.
          let blobToSend = audio.blob;
          if (holdsDeleted) {
            const rebuilt = await runCaptureEnd({
              clips: left,
              loadAudio: (clipId) => audioRepository.load(clipId),
              silenceDetection: settings.audio.silenceDetection,
            });
            // The result replaces the transcript, so a partial send would lose text.
            if (!rebuilt.silenced || rebuilt.droppedClips > 0) {
              throw new Error('could not rebuild the audio without the deleted clip');
            }
            blobToSend = rebuilt.silenced;
          }
          let speedReport: { savedSec: number; originalSec: number } | undefined;

          const su = settings.audio.speedUp;
          if (su.enabled) {
            try {
              const speedResult = await speedUpAudio(blobToSend, su.speed as SpeedFactor);
              blobToSend = speedResult.result;
              speedReport = {
                savedSec: speedResult.report.savedSec,
                originalSec: speedResult.report.originalSec,
              };
            } catch {
              /* speed-up failure must never block transcription */
            }
          }

          // A reset during speed-up must not send the audio.
          signal.throwIfAborted();

          const result = await transcribeWithCloudflare({
            audio: blobToSend,
            model: '@cf/deepgram/nova-3',
            signal,
            onRetry: (info) =>
              dispatch({
                type: 'transcribe/retry',
                status: { provider: 'nova', attempt: info.attempt, max: info.max },
              }),
          });

          return { result, speedReport };
        },
        onSuccess: ({ result, speedReport }) => {
          const heard = result.text?.trim() ?? '';
          if (heard) {
            // The run is spent even when its text is dropped.
            const landed = transcript.land(
              { tier: 't3', text: heard, audio },
              { status: 'draft', cloudTranscribeCount: spent + 1 },
            );
            recordAction('transcribe');
            dispatch({
              type: 'transcribe/success',
              stats: {
                droppedSec: 0,
                originalSec: 0,
                speedSavedSec: speedReport?.savedSec ?? 0,
                speedOriginalSec: speedReport?.originalSec ?? 0,
              },
            });
            if (landed) {
              toast.success('Transcription complete.');
            } else {
              toast.warning(
                'Cloud transcription not used: audio was added while it ran, and the newer transcript covers it.',
              );
            }
          } else {
            dispatch({ type: 'transcribe/empty' });
            toast.error('Transcription returned no text. Try again or check your audio.');
            // Single write: fold the error-log append into the same status patch.
            patchSession({
              status: 'draft',
              aiErrors: appendAiError(session!.aiErrors, {
                call: 'transcribe-cloud',
                provider: 'nova',
                kind: 'empty',
                detail: 'Cloud transcription returned no text.',
              }),
            });
          }
        },
        classifyError: (e) => {
          if ((e as Error).name === 'AbortError') {
            return {
              dispatchActions: [{ type: 'transcribe/abort' }],
              entry: {
                call: 'transcribe-cloud',
                provider: 'nova',
                kind: 'timeout',
                detail: 'Cloud transcription aborted after the 180s timeout.',
              },
            };
          }
          if (e instanceof AiCallError) {
            toast.error(friendlyAiError(e).title);
            return {
              dispatchActions: [{ type: 'transcribe/error', aiError: e }],
              entry: {
                call: 'transcribe-cloud',
                provider: e.provider,
                kind: e.kind,
                status: e.status,
                attempts: e.attemptsMade,
                detail: e.message,
                rawSnippet: e.rawDetail,
              },
            };
          }
          toast.error(`Transcription failed: ${(e as Error).message}`);
          return {
            dispatchActions: [{ type: 'transcribe/error', aiError: null }],
            entry: {
              call: 'transcribe-cloud',
              provider: 'nova',
              kind: 'parse',
              detail: (e as Error).message,
            },
          };
        },
      });
    },
    [
      session,
      transcript,
      settings,
      checkActionGuard,
      recordAction,
      patchSession,
      dispatch,
      runSignal,
    ],
  );

  const revertToLocal = useCallback(() => {
    if (transcript.revertToLocal()) {
      toast.success('Reverted to local transcription.');
    } else {
      toast.error('No local transcription to revert to.');
    }
  }, [transcript]);

  const clearTranscribeAiError = useCallback(() => {
    dispatch({ type: 'transcribe/clearAiError' });
  }, [dispatch]);

  return { backgroundT2, runT3, revertToLocal, clearTranscribeAiError };
}
