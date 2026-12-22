// The "always-current" refs (the take's collaborators, the recorder status) are
// written during render on purpose; react-hooks v7's compiler rules flag that.
/* eslint-disable react-hooks/refs */
import { useEffect, useRef, useState } from 'react';
import type { Dispatch } from 'react';
import { toast } from 'sonner';
import { useNotifications } from '@/contexts/NotificationsProvider';
import { audioRepository } from '@/services/AudioRepository';
import { createTake, type TakeDeps } from '@/services/capture/take';
import { whisperLoader } from '@/services/ai/client/localWhisper';
import { MAX_AUDIO_BYTES } from '@/lib/audioLimits';
import { checkStorageRoom } from '@/lib/persistentStorage';
import { playAlertChime } from '@/components/sessions/recording/playAlertChime';
import type { AdvisoryAction } from './sessionMachine/recordingAdvisories';
import type { SessionMachineAction, UploadStatus } from './sessionMachine/types';
import type { UseRecorder } from './useRecorder';
import type { UseWebSpeechTranscript } from './useLiveTranscript';
import type { TranscriptOwner } from './useTranscript';
import type { Session, SessionClip, Settings } from '@/types';

interface UseCapturePhaseParams {
  session: Session | undefined;
  recorder: UseRecorder;
  webSpeech: UseWebSpeechTranscript;
  webSpeechEnabled: boolean;
  transcriptionProviderOverride?: 'webspeech' | 'none' | null;
  sortedClips: SessionClip[];
  settings: Settings;
  transcript: Pick<TranscriptOwner, 'beginCapture' | 'captured'>;
  patchSession: (patch: Partial<Session>) => void;
  patchClips: (mapper: (clips: SessionClip[]) => SessionClip[]) => void;
  patchClip: (clipId: string, patch: Partial<SessionClip>) => void;
  uploadStatus: UploadStatus;
  dispatch: Dispatch<SessionMachineAction>;
}

interface CapturePhaseResult {
  backgroundWarningDismissed: boolean;
  setBackgroundWarningDismissed: (v: boolean) => void;
  backgrounded: boolean;
  whisperBubbles: string[];
  uploadStatus: UploadStatus;
  handleStartRecording: () => Promise<void>;
  handleFinishedRecording: () => Promise<void>;
  rotateClip: () => Promise<void>;
  handlePauseResume: () => void;
  handleStopAndFinish: () => void;
  handleUploadAudio: (file: File) => Promise<string | null>;
  handleDeleteClip: (clipId: string) => Promise<void>;
  /** Runs the Capture-end pipeline and applies its result. Never navigates. */
  endCapture: () => Promise<void>;
  /** A stopped take is still being saved or compiled into the transcript. */
  finishing: boolean;
}

export function useCapturePhase({
  session,
  recorder,
  webSpeech,
  webSpeechEnabled,
  transcriptionProviderOverride,
  sortedClips,
  settings,
  transcript,
  patchSession,
  patchClips,
  patchClip,
  uploadStatus,
  dispatch,
}: UseCapturePhaseParams): CapturePhaseResult {
  const { addNotification } = useNotifications();

  const [backgroundWarningDismissed, setBackgroundWarningDismissed] = useState(false);
  const [backgrounded, setBackgrounded] = useState(false);
  const [whisperBubbles, setWhisperBubbles] = useState<string[]>([]);

  // False once the page is left (re-armed for StrictMode's double mount).
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Always-current collaborators for the take, which outlives single renders.
  const depsRef = useRef<TakeDeps>(null!);
  depsRef.current = {
    session,
    recorder,
    webSpeech,
    webSpeechEnabled,
    livePreview: transcriptionProviderOverride !== 'none',
    sortedClips,
    silenceDetection: settings.audio.silenceDetection,
    transcript,
    patchSession,
    patchClips,
    patchClip,
    isMounted: () => mountedRef.current,
    setBubbles: setWhisperBubbles,
    setError: (message) => dispatch({ type: 'error/set', message }),
    showReview: () => dispatch({ type: 'view/setTab', tab: 'review' }),
    notify: addNotification,
  };

  // Reactive view of the take's unfinished work. A count, because it overlaps.
  const [pendingFinishes, setPendingFinishes] = useState(0);
  const [take] = useState(() =>
    createTake(
      () => depsRef.current,
      (delta) => setPendingFinishes((n) => n + delta),
    ),
  );

  // Auto-clear terminal upload states after 3 s.
  useEffect(() => {
    if (uploadStatus.phase !== 'done' && uploadStatus.phase !== 'error') return;
    const t = window.setTimeout(
      () => dispatch({ type: 'capture/upload', status: { phase: 'idle', message: '' } }),
      3000,
    );
    return () => window.clearTimeout(t);
  }, [uploadStatus.phase, dispatch]);

  // Warm up the Whisper worker + model as soon as the session mounts. This is a
  // best-effort preload — swallow rejections (e.g. WhisperExhaustedError) so a
  // failed warm-up never surfaces as an unhandled rejection. The record/transcribe
  // flow surfaces model unavailability through its own UI (WhisperUnavailableDialog).
  useEffect(() => {
    void whisperLoader.ensureReady().catch(() => {});
  }, []);

  // Re-arm the dismiss flag and clear last take's advisories every time a new
  // recording starts.
  useEffect(() => {
    if (recorder.status !== 'recording') return;
    dispatch({ type: 'capture/advisory', advisory: { type: 'reset' } });
    const id = window.setTimeout(() => {
      setBackgroundWarningDismissed(false);
      setBackgrounded(false);
    }, 0);
    return () => window.clearTimeout(id);
  }, [recorder.status, dispatch]);

  // When Web Speech is enabled, persist live captions to t1Transcript continuously.
  useEffect(() => {
    if (!webSpeechEnabled) return;
    const clipId = take.activeClipId();
    if (!clipId || !webSpeech.accumulatedText.trim()) return;
    patchClip(clipId, { t1Transcript: webSpeech.accumulatedText.trim() });
    // patchClip uses functional updates and `take` is stable — safe to omit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [webSpeech.accumulatedText, webSpeechEnabled]);

  // ── Audio upload ─────────────────────────────────────────────────────────
  async function handleUploadAudio(file: File): Promise<string | null> {
    if (file.size > MAX_AUDIO_BYTES) {
      dispatch({
        type: 'capture/upload',
        status: { phase: 'error', message: 'File too large — max 25 MB.' },
      });
      return null;
    }
    if (file.type && !/^(audio|video)\//.test(file.type)) {
      dispatch({
        type: 'capture/upload',
        status: { phase: 'error', message: 'Please upload an audio or video file.' },
      });
      return null;
    }

    const clipId = crypto.randomUUID();
    const now = Date.now();
    patchClips((clips) => [
      ...clips,
      {
        id: clipId,
        index: clips.length,
        durationSec: 0,
        status: 'pending',
        createdAt: now,
        updatedAt: now,
      },
    ]);

    dispatch({
      type: 'capture/upload',
      status: { phase: 'reading', message: 'Reading file…' },
    });
    try {
      const blob = new Blob([await file.arrayBuffer()], { type: file.type || 'audio/mpeg' });

      let durationSec = 0;
      try {
        const url = URL.createObjectURL(blob);
        durationSec = await new Promise<number>((resolve) => {
          const audio = new Audio();
          let settled = false;
          const settle = (v: number) => {
            if (settled) return;
            settled = true;
            URL.revokeObjectURL(url);
            resolve(v);
          };
          const t = window.setTimeout(() => settle(0), 3000);
          audio.onloadedmetadata = () => {
            clearTimeout(t);
            settle(isFinite(audio.duration) ? audio.duration : 0);
          };
          audio.onerror = () => {
            clearTimeout(t);
            settle(0);
          };
          audio.src = url;
        });
      } catch {
        /* duration stays 0 */
      }

      dispatch({
        type: 'capture/upload',
        status: { phase: 'saving', message: 'Saving audio…' },
      });
      const room = await checkStorageRoom(blob.size);
      if (room === 'full') {
        patchClips((clips) =>
          clips.filter((c) => c.id !== clipId).map((c, i) => ({ ...c, index: i })),
        );
        dispatch({
          type: 'capture/upload',
          status: { phase: 'error', message: 'Not enough device storage to save this file.' },
        });
        return null;
      }
      if (room === 'low') {
        addNotification('warning', 'Device storage is low — this file may not save completely.');
      }
      await audioRepository.save(clipId, blob);
      patchClip(clipId, { status: 'ready', durationSec });
      // As recording does: new audio on a finalized session must be able to land.
      patchSession({ status: 'draft' });
      transcript.beginCapture();

      dispatch({
        type: 'capture/upload',
        status: { phase: 'done', message: 'Audio added' },
      });
      return clipId;
    } catch (e) {
      patchClips((clips) =>
        clips.filter((c) => c.id !== clipId).map((c, i) => ({ ...c, index: i })),
      );
      dispatch({
        type: 'capture/upload',
        status: { phase: 'error', message: `Upload failed: ${(e as Error).message}` },
      });
      return null;
    }
  }

  // ── Clip management ──────────────────────────────────────────────────────
  async function handleDeleteClip(clipId: string) {
    try {
      await audioRepository.remove(clipId);
    } catch {
      toast.error('Could not delete audio — try again');
      return;
    }
    patchClips((clips) => clips.filter((c) => c.id !== clipId).map((c, i) => ({ ...c, index: i })));
  }

  // Always-current status so the (subscribe-once) event handler can guard on it.
  const recorderStatusRef = useRef(recorder.status);
  recorderStatusRef.current = recorder.status;

  // The single subscriber to the RecorderEvent stream. Every event is either
  // translated into a machine action (advisories the UI renders) or handled
  // here as a side effect (chime, toast, the auto-stop finalize below) — so a
  // new stop reason is a one-file change instead of a hook *and* a component.
  useEffect(() => {
    return recorder.subscribeEvents((e) => {
      const advise = (advisory: AdvisoryAction) => dispatch({ type: 'capture/advisory', advisory });
      switch (e.type) {
        case 'backgrounded':
          setBackgrounded(true);
          break;
        case 'silenceStart':
          if (recorderStatusRef.current === 'recording') playAlertChime();
          advise({ type: 'silenceStart' });
          break;
        case 'silenceEnd':
          advise({ type: 'silenceEnd' });
          break;
        case 'softWarn':
          advise({ type: 'softWarn' });
          break;
        case 'stopped':
          if (e.reason === 'hardCap') {
            toast.warning(
              `Hit recording length cap (${settings.recordingLimits.maxMinutes} min) — auto-stopped.`,
            );
          } else if (e.reason === 'idleAuto') {
            advise({ type: 'autoStopped' });
          } else if (e.reason === 'micDisconnected') {
            toast.warning('Microphone disconnected — recording stopped and audio saved.');
          }
          // The recorder stopped itself, so no user action will save this take.
          if (e.reason !== 'manual') take.autoStop();
          break;
      }
    });
  }, [recorder.subscribeEvents, dispatch, settings.recordingLimits.maxMinutes, take]);

  return {
    backgroundWarningDismissed,
    setBackgroundWarningDismissed,
    backgrounded,
    whisperBubbles,
    uploadStatus,
    handleStartRecording: take.start,
    handleFinishedRecording: take.finish,
    rotateClip: take.rotate,
    handlePauseResume: () => void take.pauseResume(),
    handleStopAndFinish: take.stop,
    // Tracked like a finishing take: both still write the session.
    handleUploadAudio: (file) => take.track(handleUploadAudio(file)),
    handleDeleteClip,
    endCapture: () => take.track(take.endCapture()),
    finishing: pendingFinishes > 0,
  };
}
