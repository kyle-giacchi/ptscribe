import { toast } from 'sonner';
import { audioRepository } from '@/services/AudioRepository';
import { runCaptureEnd } from '@/services/capture/runCaptureEnd';
import { transcribeLocally, LOCAL_WHISPER_DEFAULT_MODEL } from '@/services/ai/client/localWhisper';
import { checkStorageRoom } from '@/lib/persistentStorage';
import { resetLiveWhisperStats } from '@/lib/debug/liveWhisperStats';
import { createLiveTranscriber } from '@/services/transcript/liveTranscriber';
import type { UseRecorder } from '@/hooks/useRecorder';
import type { UseWebSpeechTranscript } from '@/hooks/useLiveTranscript';
import type { TranscriptOwner } from '@/hooks/useTranscript';
import type { Session, SessionClip, Settings } from '@/types';

export interface TakeDeps {
  session: Session | undefined;
  recorder: UseRecorder;
  webSpeech: UseWebSpeechTranscript;
  webSpeechEnabled: boolean;
  /** False records now and transcribes later: no chunks go to the Whisper worker. */
  livePreview: boolean;
  sortedClips: SessionClip[];
  silenceDetection: Settings['audio']['silenceDetection'];
  transcript: Pick<TranscriptOwner, 'beginCapture' | 'captured'>;
  patchSession: (patch: Partial<Session>) => void;
  patchClips: (mapper: (clips: SessionClip[]) => SessionClip[]) => void;
  patchClip: (clipId: string, patch: Partial<SessionClip>) => void;
  /** False once the page is left. */
  isMounted: () => boolean;
  setBubbles: (segments: string[]) => void;
  setError: (message: string | null) => void;
  showReview: () => void;
  notify: (type: 'warning' | 'error', message: string) => void;
}

/** Clip mutations a finish already sent through `patchClips`, replayed for Capture-end. */
type ClipsPatch = (clips: SessionClip[]) => SessionClip[];

/**
 * One recording's life, from Start to saved: pause, split, Stop and auto-stop.
 * The ordering rules that keep audio from being lost live here and nowhere else.
 *
 * `deps` is read when an operation begins, so a long-running one works with one
 * consistent set; Capture-end reads it again to see the current clip list.
 */
export function createTake(deps: () => TakeDeps, setBusy: (delta: 1 | -1) => void) {
  // The clip being recorded. Stays set through the finish, for the transcriber.
  let activeClipId: string | null = null;
  // The in-progress finish. Its transcript drain can take minutes after the mic
  // is off, so a second Stop or a new recording can arrive while it runs.
  let finishing: Promise<void> | null = null;
  // Set while a long recording is being split into its next clip.
  let rotating = false;
  // Stop was pressed mid-rotation; the rotation carries it out.
  let stopRequested = false;
  // Seconds already recorded in this recording's earlier, rotated-out clips.
  let rotatedSec = 0;
  // Consumed once by the endCapture that follows a finish, then reset, so the
  // upload flow's bare endCapture() never replays a stale record-stop patch.
  let stagedClips: ClipsPatch = (c) => c;

  const live = createLiveTranscriber({
    transcribe: (blob) => transcribeLocally(blob, LOCAL_WHISPER_DEFAULT_MODEL),
    onText: (segments) => {
      deps().setBubbles(segments);
      if (activeClipId) deps().patchClip(activeClipId, { t1Transcript: segments.join(' ') });
    },
  });

  /** Holds the session busy until `work` settles. */
  function track<T>(work: Promise<T>): Promise<T> {
    setBusy(1);
    return work.finally(() => setBusy(-1));
  }

  // ── Recording controls ───────────────────────────────────────────────────
  async function start(): Promise<void> {
    const d = deps();
    d.setError(null);
    if (!d.session) return;
    // The finishing take still owns the live transcriber and activeClipId.
    if (finishing || rotating) {
      toast.info('Still finishing the last recording — try again in a moment.');
      return;
    }
    rotatedSec = 0;
    if (await startClip(d)) d.transcript.beginCapture();
  }

  /** Opens a new clip and starts the mic on it. False = the mic did not start. */
  async function startClip(d: TakeDeps): Promise<boolean> {
    const { recorder, webSpeech, patchClips, patchSession } = d;
    const clipId = crypto.randomUUID();
    const now = Date.now();
    activeClipId = clipId;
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
    patchSession({ status: 'recording' });

    d.setBubbles([]);
    live.reset();
    resetLiveWhisperStats();
    // No live preview means record-now-transcribe-later: skip the live Whisper
    // preview pipeline so no chunks are sent to the (possibly unavailable) worker.
    recorder.onChunk.current = d.livePreview ? live.push : null;

    const ok = await recorder.start(clipId, rotatedSec);
    if (!ok) {
      activeClipId = null;
      patchClips((clips) => clips.filter((c) => c.id !== clipId));
      patchSession({ status: 'draft' });
      if (d.isMounted()) {
        toast.error(
          'Could not access microphone. Check that microphone permission is granted in your browser settings.',
        );
      }
      return false;
    }

    if (d.webSpeechEnabled && webSpeech.supported) {
      webSpeech.reset();
      webSpeech.start(() => deps().recorder.getDurationSec());
    }
    return true;
  }

  /** Splits a long recording: saves the current clip and carries on in a new one. */
  async function rotate(): Promise<void> {
    if (finishing || rotating) return;
    // Tracked as one finish, so finalize and reset stay blocked between clips.
    await track(splitRecording());
  }

  async function splitRecording(): Promise<void> {
    const d = deps();
    rotating = true;
    stopRequested = false;
    let recording: boolean;
    try {
      // Skips the transcript drain: it can take minutes, all of them unrecorded.
      await finish({ drain: false });
      rotatedSec += d.recorder.getDurationSec();
      if (!d.isMounted()) return;
      recording = !stopRequested && (await startClip(d));
    } finally {
      rotating = false;
    }
    if (!d.isMounted()) return;
    if (recording && !stopRequested) {
      toast.info('Started a new clip — long sessions are split automatically for transcription.');
      return;
    }
    // Stop was pressed, or the mic did not come back: wrap up what was recorded.
    if (recording) await finish();
    await complete({ openReview: true });
  }

  async function pauseResume(): Promise<void> {
    const d = deps();
    const { recorder, webSpeech, sortedClips } = d;
    if (recorder.status === 'recording') {
      recorder.pause();
      if (d.webSpeechEnabled) webSpeech.stop();
      // Drain any in-flight Whisper work so the result appears as a bubble before pausing.
      const currentT1 = await live.flush();
      const clipId = activeClipId;
      if (clipId && currentT1) {
        d.patchClip(clipId, { t1Transcript: currentT1 });
      }
      const prevT1Texts = sortedClips
        .filter((c) => c.id !== clipId)
        .map((c) => c.t1Transcript?.trim())
        .filter((t): t is string => Boolean(t));
      const allT1Texts = [...prevT1Texts, ...(currentT1 ? [currentT1] : [])];
      if (allT1Texts.length > 0) {
        d.patchSession({ t1Transcript: allT1Texts.join('\n\n') });
      }
    } else if (recorder.status === 'paused') {
      recorder.resume();
      recorder.onChunk.current = d.livePreview ? live.push : null;
      if (d.webSpeechEnabled && webSpeech.supported) {
        webSpeech.start(() => deps().recorder.getDurationSec());
      }
    }
  }

  /** Stops the mic and saves the clip. Repeat calls share the finish in progress. */
  function finish(opts?: { drain: boolean }): Promise<void> {
    finishing ??= track(
      finishRecording(opts?.drain ?? true).finally(() => {
        finishing = null;
      }),
    );
    return finishing;
  }

  async function finishRecording(drain: boolean): Promise<void> {
    const d = deps();
    const { session, recorder, webSpeech, sortedClips, patchClips, patchSession } = d;
    // Every clip mutation below goes through `stage`, which both persists it and
    // records it into `stagedClips` so the Capture-end pass that follows can
    // work from a clip list that is current *now*, rather than deferring a frame
    // and hoping React committed in between.
    let staged: ClipsPatch = (c) => c;
    stagedClips = staged;
    const stage = (fn: ClipsPatch) => {
      const prev = staged;
      staged = (c) => fn(prev(c));
      stagedClips = staged;
      patchClips(fn);
    };
    // Mirrors patchClip exactly, updatedAt bump included.
    const stageClip = (id: string, patch: Partial<SessionClip>) =>
      stage((clips) =>
        clips.map((c) => (c.id === id ? { ...c, ...patch, updatedAt: Date.now() } : c)),
      );

    if (!session) return;
    const clipId = activeClipId;

    // Mic off first: draining the live transcript can take minutes, and nothing
    // said after Stop may be recorded. activeClipId stays set until the drain
    // is done, because the transcriber writes t1Transcript through it.
    recorder.onChunk.current = null;
    const stopped = recorder.stop();
    webSpeech.stop();
    const flushed = drain ? live.flush() : null;

    const finalBlob = await stopped;
    // Read the live store snapshot — `stop()` has committed the final paused
    // value to it synchronously, and unlike `recorder.durationSec` state it is
    // not subject to the async render commit.
    const durationSec = recorder.getDurationSec();

    // Save before waiting on the transcript, so closing the tab during a slow
    // drain doesn't lose the consolidated audio. A failed save leaves the
    // chunks behind for useAudioRecovery.
    const saveClip = async (id: string): Promise<void> => {
      if (!finalBlob) {
        try {
          await audioRepository.remove(id);
        } catch {
          /* ignore */
        }
        stage((clips) => clips.filter((c) => c.id !== id).map((c, i) => ({ ...c, index: i })));
        return;
      }
      const room = await checkStorageRoom(finalBlob.size);
      if (room === 'full') {
        stageClip(id, {
          status: 'failed',
          errorMessage: 'Not enough device storage to save this recording.',
        });
        return;
      }
      if (room === 'low') {
        d.notify('warning', 'Device storage is low — this recording may not save completely.');
      }
      try {
        await audioRepository.save(id, finalBlob);
      } catch (e) {
        d.setError(`Could not save audio: ${(e as Error).message}`);
        stageClip(id, { status: 'failed', errorMessage: (e as Error).message });
        return;
      }
      audioRepository.clearChunks(id).catch((e) => {
        if (import.meta.env.DEV) {
          console.warn('[take] clearChunks failed:', e);
        }
      });
      stageClip(id, { status: 'ready', durationSec });
    };

    // A failed save still ends the take: the text is kept and the status leaves 'recording'.
    if (clipId) await saveClip(clipId);
    // Undrained, the chunk still in flight lands in the next clip's preview text.
    const whisperT1 = flushed ? await flushed : live.text();
    activeClipId = null;

    const webSpeechT1 = d.webSpeechEnabled && clipId ? webSpeech.accumulatedText.trim() : '';
    const currentClipT1 = webSpeechT1 || whisperT1;

    // Staged so the Capture-end pass sees text that landed after the last render.
    if (clipId && currentClipT1) {
      stageClip(clipId, { t1Transcript: currentClipT1 });
    }
    webSpeech.reset();
    live.reset();

    const prevT1Texts = sortedClips
      .filter((c) => c.id !== clipId)
      .map((c) => c.t1Transcript?.trim())
      .filter((t): t is string => Boolean(t));
    const allT1Texts = [...prevT1Texts, ...(currentClipT1 ? [currentClipT1] : [])];
    patchSession({
      status: 'draft',
      ...(allT1Texts.length > 0 ? { t1Transcript: allT1Texts.join('\n\n') } : {}),
    });
  }

  // ── Capture end — run the pipeline, apply its result ─────────────────────
  // Replays the clip mutations the last finish just made (held in
  // stagedClips, since React may not have committed them yet), then resets
  // it so a bare endCapture() from the upload flow never replays a stale
  // record-stop patch.
  async function endCapture(): Promise<void> {
    const d = deps();
    const clips = stagedClips(d.sortedClips);
    stagedClips = (c) => c;

    let result;
    try {
      result = await runCaptureEnd({
        clips,
        loadAudio: (clipId) => audioRepository.load(clipId),
        silenceDetection: d.silenceDetection,
      });
    } catch (e) {
      d.notify('error', `Could not combine clips for playback: ${(e as Error).message}`);
      return;
    }

    if (result.droppedClips > 0) {
      d.notify(
        'warning',
        `${result.droppedClips} clip${result.droppedClips === 1 ? '' : 's'} could not be loaded for playback.`,
      );
    }
    if (result.trimFailures > 0 && import.meta.env.DEV) {
      // Untrimmed audio still transcribes, so this is not user-facing — but a VAD
      // regression used to be invisible here, showing up only as a slow T2.
      console.warn(`[take] silence trim failed for ${result.trimFailures} clip(s)`);
    }
    d.transcript.captured(result);
  }

  /** The one path from a saved take to the transcript. */
  async function complete({ openReview }: { openReview: boolean }): Promise<void> {
    await endCapture();
    if (openReview) deps().showReview();
  }

  function stop(): void {
    if (rotating) {
      stopRequested = true;
      return;
    }
    // A repeat Stop must not run Capture-end a second time.
    if (finishing) return;
    // The Stop button's caller has already navigated.
    void track(finish().then(() => complete({ openReview: false })));
  }

  /** The recorder stopped itself (length cap, idle, mic lost). */
  function autoStop(): void {
    if (finishing) return;
    void track(finish().then(() => complete({ openReview: true })));
  }

  return {
    start,
    pauseResume,
    rotate,
    finish,
    stop,
    autoStop,
    endCapture,
    track,
    activeClipId: () => activeClipId,
  };
}
