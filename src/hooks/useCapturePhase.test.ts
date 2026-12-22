import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { audioRepository } from '@/services/AudioRepository';
import { abortNextPutAfterSuccess } from '@/test/abortNextPut';
import type { Session, SessionClip, Settings } from '@/types';
import type { UseRecorder } from './useRecorder';

const h = vi.hoisted(() => ({
  flush: vi.fn<() => Promise<string>>(),
  reset: vi.fn(),
  toastInfo: vi.fn(),
  captureEnd: vi.fn(),
}));

vi.mock('@/services/transcript/liveTranscriber', () => ({
  createLiveTranscriber: () => ({ push: vi.fn(), flush: h.flush, reset: h.reset, text: () => '' }),
}));
vi.mock('@/services/ai/client/localWhisper', () => ({
  whisperLoader: { ensureReady: () => Promise.resolve() },
  transcribeLocally: vi.fn(),
  LOCAL_WHISPER_DEFAULT_MODEL: 'whisper-tiny.en',
}));
vi.mock('@/contexts/NotificationsProvider', () => ({
  useNotifications: () => ({ addNotification: vi.fn() }),
}));
vi.mock('@/services/capture/runCaptureEnd', () => ({ runCaptureEnd: h.captureEnd }));
vi.mock('sonner', () => ({ toast: { info: h.toastInfo, error: vi.fn(), warning: vi.fn() } }));

import { useCapturePhase } from './useCapturePhase';

function setup(session: Partial<Session> = {}) {
  let clips: SessionClip[] = [];
  const order: string[] = [];
  let emit: (e: unknown) => void = () => {};
  const dispatch = vi.fn();
  const patchClip = vi.fn();
  const recorder = {
    status: 'recording',
    getDurationSec: () => 3,
    onChunk: { current: null },
    subscribeEvents: (cb: (e: unknown) => void) => {
      emit = cb;
      return () => {};
    },
    pause: vi.fn(),
    start: vi.fn(async (clipId: string) => {
      await audioRepository.appendChunk(clipId, 0, new Blob(['audio']));
      return true;
    }),
    stop: vi.fn(async () => {
      order.push('stop');
      return new Blob(['audio']);
    }),
  };
  h.flush.mockImplementation(async () => {
    order.push('flush');
    return '';
  });
  const patchSession = vi.fn();
  const captured = vi.fn();
  const { result, rerender } = renderHook(() =>
    useCapturePhase({
      session: { id: 's1', clips: [], ...session } as unknown as Session,
      recorder: recorder as unknown as UseRecorder,
      webSpeech: { accumulatedText: '', stop: vi.fn(), reset: vi.fn() } as never,
      webSpeechEnabled: false,
      sortedClips: clips,
      settings: { recordingLimits: { maxMinutes: 90 }, audio: {} } as Settings,
      transcript: { beginCapture: vi.fn(), captured },
      patchSession,
      patchClips: (mapper) => {
        clips = mapper(clips);
      },
      patchClip,
      uploadStatus: { phase: 'idle', message: '' },
      dispatch,
    }),
  );
  return {
    result,
    rerender,
    recorder,
    order,
    patchSession,
    patchClip,
    dispatch,
    emit: (e: unknown) => emit(e),
    clips: () => clips,
  };
}

beforeEach(async () => {
  vi.clearAllMocks();
  h.captureEnd.mockResolvedValue({
    silenced: null,
    droppedClips: 0,
    trimFailures: 0,
    t1: '',
    baseline: '',
  });
  await audioRepository.clear();
});

describe('useCapturePhase — finishing a recording', () => {
  it('stops the mic before draining, saves while draining, and blocks a second take', async () => {
    const { result, recorder, order, clips } = setup();
    await act(() => result.current.handleStartRecording());
    const clipId = clips()[0].id;
    let finishDrain!: (text: string) => void;
    h.flush.mockImplementation(() => {
      order.push('flush');
      return new Promise((resolve) => {
        finishDrain = resolve;
      });
    });

    let finished!: Promise<void>;
    await act(async () => {
      finished = result.current.handleFinishedRecording();
    });

    expect(order).toEqual(['stop', 'flush']);
    await waitFor(() => expect(clips()[0].status).toBe('ready'));
    expect(await audioRepository.load(clipId)).not.toBeNull();

    h.reset.mockClear();
    await act(async () => {
      result.current.handleStopAndFinish();
      await result.current.handleStartRecording();
    });
    expect(recorder.stop).toHaveBeenCalledOnce();
    expect(recorder.start).toHaveBeenCalledOnce();
    expect(h.reset).not.toHaveBeenCalled();
    expect(h.toastInfo).toHaveBeenCalledOnce();

    await act(async () => {
      finishDrain('last words');
      await finished;
    });
    expect(clips()[0].t1Transcript).toBe('last words');
  });

  it('ends the take and keeps the chunks when the save transaction aborts', async () => {
    const { result, patchSession, clips } = setup();
    await act(() => result.current.handleStartRecording());
    const clipId = clips()[0].id;

    const restore = abortNextPutAfterSuccess();
    await act(() => result.current.handleFinishedRecording());
    restore();

    expect(clips()[0].status).toBe('failed');
    expect(patchSession).toHaveBeenLastCalledWith({ status: 'draft' });
    expect(await audioRepository.hasChunks(clipId)).toBe(true);
  });
});

describe('useCapturePhase — splitting a long recording', () => {
  it('starts the next clip without waiting for the transcript drain', async () => {
    const { result, recorder, clips } = setup();
    await act(() => result.current.handleStartRecording());
    h.flush.mockImplementation(() => new Promise(() => {}));

    await act(() => result.current.rotateClip());

    expect(clips().map((c) => c.status)).toEqual(['ready', 'pending']);
    // The first clip's seconds carry over, so the length limit still applies.
    expect(recorder.start).toHaveBeenLastCalledWith(clips()[1].id, 3);
    expect(h.captureEnd).not.toHaveBeenCalled();
  });

  it('Stop pressed during the split ends the recording', async () => {
    const { result, recorder, clips } = setup();
    await act(() => result.current.handleStartRecording());

    await act(async () => {
      const rotated = result.current.rotateClip();
      result.current.handleStopAndFinish();
      await rotated;
    });

    expect(recorder.start).toHaveBeenCalledOnce();
    expect(clips()).toHaveLength(1);
    expect(h.captureEnd).toHaveBeenCalledOnce();
  });
});

describe('useCapturePhase — pause, auto-stop and delete', () => {
  it('pause keeps the take open and shows the text heard so far', async () => {
    const { result, recorder, patchSession, patchClip, clips } = setup();
    await act(() => result.current.handleStartRecording());
    h.flush.mockResolvedValue('so far');

    await act(async () => result.current.handlePauseResume());

    expect(recorder.pause).toHaveBeenCalledOnce();
    expect(recorder.stop).not.toHaveBeenCalled();
    expect(patchClip).toHaveBeenCalledWith(clips()[0].id, { t1Transcript: 'so far' });
    expect(patchSession).toHaveBeenCalledWith({ t1Transcript: 'so far' });
  });

  it('auto-stop saves, combines and opens review once', async () => {
    const { result, rerender, dispatch, emit, clips } = setup();
    await act(() => result.current.handleStartRecording());
    rerender();

    await act(async () => {
      emit({ type: 'stopped', reason: 'idleAuto' });
      emit({ type: 'stopped', reason: 'idleAuto' });
    });

    await waitFor(() =>
      expect(dispatch).toHaveBeenCalledWith({ type: 'view/setTab', tab: 'review' }),
    );
    expect(clips()[0].status).toBe('ready');
    expect(h.captureEnd).toHaveBeenCalledOnce();
    expect(h.captureEnd.mock.calls[0][0].clips[0].status).toBe('ready');
  });

  it('delete removes the clip and its audio', async () => {
    const { result, clips } = setup();
    await act(() => result.current.handleStartRecording());
    const clipId = clips()[0].id;
    await act(() => result.current.handleFinishedRecording());

    await act(() => result.current.handleDeleteClip(clipId));

    expect(clips()).toHaveLength(0);
    expect(await audioRepository.load(clipId)).toBeNull();
  });
});

describe('useCapturePhase — upload', () => {
  it('re-opens a finalized session once the audio is saved, so its text can land', async () => {
    const { result, patchSession } = setup({ status: 'finalized' });
    const src = vi.spyOn(HTMLMediaElement.prototype, 'src', 'set').mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      this.onerror?.('unreadable');
    });

    await act(() => result.current.handleUploadAudio(new File(['x'], 'a.mp3')));
    src.mockRestore();

    expect(patchSession).toHaveBeenCalledWith({ status: 'draft' });
  });

  it('leaves a finalized session alone when the file is refused', async () => {
    const { result, patchSession } = setup({ status: 'finalized' });
    await act(() =>
      result.current.handleUploadAudio(new File(['x'], 'a.txt', { type: 'text/plain' })),
    );
    expect(patchSession).not.toHaveBeenCalled();
  });
});
