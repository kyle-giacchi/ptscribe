import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import {
  useBackgroundTranscription,
  transcribeWithLocalWhisper,
} from './useBackgroundTranscription';
import type { CapturedAudio } from '@/services/transcript/transcript';
import type { Session } from '@/types';

// ── Module mocks ──────────────────────────────────────────────────────────────

const mockAddNotification = vi.fn();
vi.mock('@/contexts/NotificationsProvider', () => ({
  useNotifications: () => ({ addNotification: mockAddNotification }),
}));

vi.mock('@/lib/audio/vadML', () => ({
  findSpeechRangesML: vi.fn(),
}));

vi.mock('@/lib/audio/vad', () => ({
  DEFAULT_VAD_OPTIONS: {},
}));

vi.mock('@/lib/audio/silenceTrim', () => ({
  extractRanges: vi.fn(),
  trimSilence: vi.fn(),
}));

vi.mock('@/services/ai/client/localWhisper', () => ({
  blobToFloat32: vi.fn(),
  transcribeFloat32Parallel: vi.fn(),
  canUseAccurateModel: vi.fn(),
  LOCAL_WHISPER_DEFAULT_MODEL: 'Xenova/whisper-tiny.en',
  LOCAL_WHISPER_ACCURATE_MODEL: 'Xenova/whisper-small.en',
}));

// ── Import mocked functions ───────────────────────────────────────────────────

import { findSpeechRangesML } from '@/lib/audio/vadML';
import { extractRanges } from '@/lib/audio/silenceTrim';
import {
  blobToFloat32,
  canUseAccurateModel,
  transcribeFloat32Parallel,
} from '@/services/ai/client/localWhisper';

const mockFindSpeechRangesML = vi.mocked(findSpeechRangesML);
const mockExtractRanges = vi.mocked(extractRanges);
const mockBlobToFloat32 = vi.mocked(blobToFloat32);
const mockTranscribeFloat32Parallel = vi.mocked(transcribeFloat32Parallel);

// ── Helpers ───────────────────────────────────────────────────────────────────

const SAMPLES = 32_000; // 2 seconds — above the 0.5s minimum

function makeSession(overrides: Partial<Session> = {}): Session {
  return { id: 'sess1', status: 'draft', ...overrides } as Session;
}

function makeSilencedBlob() {
  return new Blob([new Uint8Array(100)], { type: 'audio/webm' });
}

function makeAudio() {
  return { blob: makeSilencedBlob(), kept: '', clipIds: [] };
}

// ── Setup ─────────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.clearAllMocks();

  mockBlobToFloat32.mockResolvedValue(new Float32Array(SAMPLES));
  mockFindSpeechRangesML.mockResolvedValue([{ startSec: 0, endSec: 2 }]);
  mockExtractRanges.mockReturnValue(new Float32Array(SAMPLES));
  mockTranscribeFloat32Parallel.mockResolvedValue(['hello world']);
  vi.mocked(canUseAccurateModel).mockReturnValue(true);
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('useBackgroundTranscription — guard conditions', () => {
  it('does nothing when session is undefined', async () => {
    const patchSession = vi.fn();

    renderHook(() =>
      useBackgroundTranscription({
        accurate: false,
        session: undefined,
        patchSession,
        land: vi.fn(),
        audio: makeAudio(),
      }),
    );

    // Allow effects to settle
    await new Promise((r) => setTimeout(r, 50));

    expect(patchSession).not.toHaveBeenCalled();
    expect(mockBlobToFloat32).not.toHaveBeenCalled();
  });

  it('does nothing when audio is null', async () => {
    const patchSession = vi.fn();

    renderHook(() =>
      useBackgroundTranscription({
        accurate: false,
        session: makeSession(),
        patchSession,
        land: vi.fn(),
        audio: null,
      }),
    );

    await new Promise((r) => setTimeout(r, 50));

    expect(patchSession).not.toHaveBeenCalled();
    expect(mockBlobToFloat32).not.toHaveBeenCalled();
  });
});

describe('useBackgroundTranscription — T2 success path', () => {
  it('reports the Whisper text as T2, with the audio it covers', async () => {
    const land = vi.fn();
    const audio = makeAudio();

    renderHook(() =>
      useBackgroundTranscription({
        accurate: false,
        session: makeSession(),
        patchSession: vi.fn(),
        land,
        audio,
      }),
    );

    await waitFor(() => expect(land).toHaveBeenCalled());

    expect(land).toHaveBeenCalledWith({ tier: 't2', text: 'hello world', audio });
  });
});

describe('useBackgroundTranscription — higher accuracy', () => {
  const start = (land = vi.fn()) => {
    const audio = makeAudio();
    renderHook(() =>
      useBackgroundTranscription({
        session: makeSession(),
        patchSession: vi.fn(),
        land,
        audio,
        accurate: true,
      }),
    );
    return land;
  };
  const models = () => mockTranscribeFloat32Parallel.mock.calls.map((c) => c[1]);

  it('uses the small model when the setting is on', async () => {
    const land = start();
    await waitFor(() => expect(land).toHaveBeenCalled());
    expect(models()).toEqual(['Xenova/whisper-small.en']);
    expect(mockAddNotification).not.toHaveBeenCalled();
  });

  it('falls back to the standard model with a warning when the small one fails', async () => {
    mockTranscribeFloat32Parallel.mockRejectedValueOnce(new Error('out of memory'));
    const land = start();
    await waitFor(() => expect(land).toHaveBeenCalled());
    expect(models()).toEqual(['Xenova/whisper-small.en', 'Xenova/whisper-tiny.en']);
    expect(mockAddNotification).toHaveBeenCalledWith(
      'warning',
      expect.stringContaining('standard one was used'),
    );
  });

  it('uses the standard model on a device that cannot run the small one', async () => {
    vi.mocked(canUseAccurateModel).mockReturnValue(false);
    const land = start();
    await waitFor(() => expect(land).toHaveBeenCalled());
    expect(models()).toEqual(['Xenova/whisper-tiny.en']);
  });
});

describe('useBackgroundTranscription — speech-not-found', () => {
  it('shows a warning notification when Whisper finds no speech', async () => {
    // Return too few samples to pass the 0.5s minimum threshold after VAD
    mockExtractRanges.mockReturnValue(new Float32Array(100)); // < SR * 0.5 = 8000

    renderHook(() =>
      useBackgroundTranscription({
        accurate: false,
        session: makeSession(),
        patchSession: vi.fn(),
        land: vi.fn(),
        audio: makeAudio(),
      }),
    );

    await waitFor(() => expect(mockAddNotification).toHaveBeenCalled());

    expect(mockAddNotification).toHaveBeenCalledWith('warning', expect.any(String));
  });
});

describe('useBackgroundTranscription — re-run on blob change', () => {
  it('re-runs T2 when the audio changes', async () => {
    const audio1 = { blob: new Blob([new Uint8Array(100)]), kept: '', clipIds: [] };
    const audio2 = { blob: new Blob([new Uint8Array(200)]), kept: '', clipIds: [] };
    const land = vi.fn();

    const { rerender } = renderHook(
      ({ audio }: { audio: CapturedAudio }) =>
        useBackgroundTranscription({
          accurate: false,
          session: makeSession(),
          patchSession: vi.fn(),
          land,
          audio,
        }),
      { initialProps: { audio: audio1 } },
    );

    await waitFor(() => expect(land).toHaveBeenCalledTimes(1));

    rerender({ audio: audio2 });

    await waitFor(() => expect(land).toHaveBeenCalledTimes(2));
  });

  it('does not run a second time when the same blob instance is kept', async () => {
    const audio = { blob: new Blob([new Uint8Array(100)]), kept: '', clipIds: [] };
    const land = vi.fn();
    const session = makeSession();

    const { rerender } = renderHook(() =>
      useBackgroundTranscription({ accurate: false, session, patchSession: vi.fn(), land, audio }),
    );

    await waitFor(() => expect(land).toHaveBeenCalledTimes(1));

    rerender();
    await new Promise((r) => setTimeout(r, 50));

    expect(land).toHaveBeenCalledTimes(1);
  });
});

// ── Abort behavior (Plan 13) ────────────────────────────────────────────────

/**
 * Replace `transcribeFloat32Parallel` with a deferred promise so a pass can be
 * held in-flight while we mutate the hook (change blob / unmount). Returns a
 * `resolve` to settle the held pass afterwards, plus the captured abort signal.
 */
function deferParallelPass() {
  let resolve!: (texts: string[]) => void;
  const captured: { signal?: AbortSignal } = {};
  mockTranscribeFloat32Parallel.mockImplementation(async () => {
    return new Promise<string[]>((res) => {
      resolve = res;
    });
  });
  return { resolve: (texts: string[]) => resolve(texts), captured };
}

describe('useBackgroundTranscription — abort on blob change', () => {
  it('aborts the prior pass and starts a fresh one when the blob changes mid-pass', async () => {
    const { resolve } = deferParallelPass();
    const audio1 = { blob: new Blob([new Uint8Array(100)]), kept: '', clipIds: [] };
    const audio2 = { blob: new Blob([new Uint8Array(200)]), kept: '', clipIds: [] };
    const land = vi.fn();
    const session = makeSession();

    const { rerender } = renderHook(
      ({ audio }: { audio: CapturedAudio }) =>
        useBackgroundTranscription({
          accurate: false,
          session,
          patchSession: vi.fn(),
          land,
          audio,
        }),
      { initialProps: { audio: audio1 } },
    );

    // First pass is now in-flight (parallel call entered, awaiting resolve).
    await waitFor(() => expect(mockTranscribeFloat32Parallel).toHaveBeenCalledTimes(1));

    // Swap to a fresh parallel impl for the second pass so it can complete.
    mockTranscribeFloat32Parallel.mockResolvedValue(['second pass']);

    // Change the blob mid-pass — reset effect should abort the first controller.
    rerender({ audio: audio2 });

    // Second pass should complete and patch with its result.
    await waitFor(() =>
      expect(land).toHaveBeenCalledWith(expect.objectContaining({ text: 'second pass' })),
    );

    // Now resolve the (aborted) first pass; its guard must drop the write so the
    // only patch is from the second pass.
    resolve(['first pass — should be dropped']);
    await new Promise((r) => setTimeout(r, 50));

    const landedTexts = land.mock.calls.map((c) => (c[0] as { text: string }).text);
    expect(landedTexts).not.toContain('first pass — should be dropped');
  });
});

describe('useBackgroundTranscription — abort on unmount', () => {
  it('does not land after unmount mid-pass', async () => {
    const { resolve } = deferParallelPass();
    const land = vi.fn();
    const audio = makeAudio();
    const session = makeSession();

    const { unmount } = renderHook(() =>
      useBackgroundTranscription({ accurate: false, session, patchSession: vi.fn(), land, audio }),
    );

    await waitFor(() => expect(mockTranscribeFloat32Parallel).toHaveBeenCalledTimes(1));

    // Unmount while the pass is in-flight — unmount effect aborts the controller.
    unmount();

    // Resolve after unmount; the abort guard in .then must bail before any write.
    resolve(['post-unmount result']);
    await new Promise((r) => setTimeout(r, 50));

    expect(land).not.toHaveBeenCalled();
  });
});

describe('transcribeWithLocalWhisper — direct abort checks', () => {
  it('returns { ok: false, error: "Aborted." } for a pre-aborted signal without calling the parallel pass', async () => {
    const controller = new AbortController();
    controller.abort();

    const result = await transcribeWithLocalWhisper(
      makeSilencedBlob(),
      undefined,
      controller.signal,
    );

    expect(result).toEqual({ ok: false, error: 'Aborted.' });
    expect(mockTranscribeFloat32Parallel).not.toHaveBeenCalled();
    expect(mockBlobToFloat32).not.toHaveBeenCalled();
  });

  it('aborts after decode (before VAD/parallel) when the signal trips during blobToFloat32', async () => {
    const controller = new AbortController();
    // Abort while decoding; the post-decode check should catch it before any
    // VAD work or the parallel Whisper pass runs.
    mockBlobToFloat32.mockImplementation(async () => {
      controller.abort();
      return new Float32Array(SAMPLES);
    });

    const result = await transcribeWithLocalWhisper(
      makeSilencedBlob(),
      undefined,
      controller.signal,
    );

    expect(result).toEqual({ ok: false, error: 'Aborted.' });
    expect(mockFindSpeechRangesML).not.toHaveBeenCalled();
    expect(mockTranscribeFloat32Parallel).not.toHaveBeenCalled();
  });

  it('stops in the VAD loop on a multi-chunk pass aborted after the first chunk', async () => {
    const controller = new AbortController();
    // Two chunks worth of samples (chunkLen = 16000 * 120). Abort during the
    // first chunk's VAD so the top-of-loop check stops the second iteration.
    const chunkLen = 16_000 * 120;
    mockBlobToFloat32.mockResolvedValue(new Float32Array(chunkLen + 16_000));
    let vadCalls = 0;
    mockFindSpeechRangesML.mockImplementation(async () => {
      vadCalls++;
      controller.abort();
      return [{ startSec: 0, endSec: 2 }];
    });

    const result = await transcribeWithLocalWhisper(
      makeSilencedBlob(),
      undefined,
      controller.signal,
    );

    expect(result).toEqual({ ok: false, error: 'Aborted.' });
    expect(vadCalls).toBe(1); // second iteration short-circuited by the loop guard
    expect(mockTranscribeFloat32Parallel).not.toHaveBeenCalled();
  });
});
