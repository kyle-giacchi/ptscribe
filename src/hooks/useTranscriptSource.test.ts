import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { renderHook } from '@testing-library/react';
import { toast } from 'sonner';
import * as demo from '@/lib/demoMode';
import { runCaptureEnd } from '@/services/capture/runCaptureEnd';
import { useTranscriptSource, type UseTranscriptSourceParams } from './useTranscriptSource';
import { MAX_TRANSCRIBES_PER_SESSION } from '@/types';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock('@/services/capture/runCaptureEnd', () => ({ runCaptureEnd: vi.fn() }));
vi.mock('@/services/ai/client/cloudflare', () => ({ transcribeWithCloudflare: vi.fn() }));
// useBackgroundTranscription pulls in NotificationsProvider via useNotifications;
// stub it so the hook renders without the full provider tree.
vi.mock('./useBackgroundTranscription', () => ({
  useBackgroundTranscription: () => ({ phase: 'idle' }),
}));

const audio = { blob: new Blob(['x'], { type: 'audio/webm' }), kept: '', clipIds: [] as string[] };

function makeTranscript(land = vi.fn(() => true)) {
  return { audio, land } as unknown as UseTranscriptSourceParams['transcript'];
}

function makeParams(overrides: Record<string, unknown> = {}): UseTranscriptSourceParams {
  return {
    session: { id: 's1', type: 'evaluation', clips: [], status: 'draft' } as never,
    transcript: makeTranscript(),
    settings: { audio: { speedUp: { enabled: false, speed: 1.25 } }, session: {} } as never,
    patchSession: vi.fn(),
    dispatch: vi.fn(),
    checkActionGuard: vi.fn(() => ({ allowed: true as const })),
    runSignal: () => new AbortController().signal,
    recordAction: vi.fn(),
    ...overrides,
  };
}

describe('runT3 demo-mode guard', () => {
  beforeEach(() => vi.clearAllMocks());

  it('refuses to call Nova when demo mode is on', async () => {
    vi.spyOn(demo, 'isDemoMode').mockReturnValue(true);
    const { transcribeWithCloudflare: transcribe } =
      await import('@/services/ai/client/cloudflare');
    const params = makeParams();
    const { result } = renderHook(() => useTranscriptSource(params));
    await result.current.runT3();
    expect(transcribe).not.toHaveBeenCalled();
    expect(params.checkActionGuard).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Cloud transcription is disabled in demo mode.');
  });
});

describe('runT3 after a clip is deleted', () => {
  beforeEach(() => vi.clearAllMocks());

  const combined = { ...audio, clipIds: ['kept-clip', 'deleted-clip'] };

  async function run(clips: { id: string }[]) {
    vi.spyOn(demo, 'isDemoMode').mockReturnValue(false);
    const { transcribeWithCloudflare: transcribe } =
      await import('@/services/ai/client/cloudflare');
    (transcribe as Mock).mockResolvedValue({ text: 'heard' });
    const params = makeParams({
      session: { id: 's1', type: 'evaluation', clips, status: 'draft' },
      transcript: { audio: combined, land: vi.fn(() => true) },
    });
    const { result } = renderHook(() => useTranscriptSource(params));
    await result.current.runT3();
    return transcribe as Mock;
  }

  it('sends audio rebuilt from the clips that are left', async () => {
    const rebuilt = new Blob(['rebuilt']);
    vi.mocked(runCaptureEnd).mockResolvedValue({ silenced: rebuilt, droppedClips: 0 } as never);

    const transcribe = await run([{ id: 'kept-clip' }]);

    expect(vi.mocked(runCaptureEnd).mock.calls[0][0].clips).toEqual([{ id: 'kept-clip' }]);
    expect(transcribe.mock.calls[0][0].audio).toBe(rebuilt);
  });

  it('sends nothing when every clip in it is gone', async () => {
    const transcribe = await run([]);
    expect(transcribe).not.toHaveBeenCalled();
  });
});

describe('runT3 session-backed cap', () => {
  beforeEach(() => vi.clearAllMocks());

  it('blocks Nova when session.cloudTranscribeCount already equals the cap', async () => {
    vi.spyOn(demo, 'isDemoMode').mockReturnValue(false);
    const { transcribeWithCloudflare: transcribe } =
      await import('@/services/ai/client/cloudflare');
    const params = makeParams({
      session: {
        id: 's1',
        type: 'evaluation',
        clips: [],
        status: 'draft',
        cloudTranscribeCount: MAX_TRANSCRIBES_PER_SESSION,
      } as never,
    });
    const { result } = renderHook(() => useTranscriptSource(params));
    await result.current.runT3();
    expect(transcribe).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      'Cloud transcription was already used for this session.',
    );
  });

  it('increments cloudTranscribeCount on a successful Nova pass', async () => {
    vi.spyOn(demo, 'isDemoMode').mockReturnValue(false);
    const { transcribeWithCloudflare: transcribe } =
      await import('@/services/ai/client/cloudflare');
    (transcribe as Mock).mockResolvedValue({ text: 'final transcript' });
    const params = makeParams({
      session: {
        id: 's1',
        type: 'evaluation',
        clips: [],
        status: 'draft',
        cloudTranscribeCount: 0,
      } as never,
    });
    const { result } = renderHook(() => useTranscriptSource(params));
    await result.current.runT3();
    expect(params.transcript.land).toHaveBeenCalledWith(
      { tier: 't3', text: 'final transcript', audio },
      { status: 'draft', cloudTranscribeCount: 1 },
    );
    expect(toast.success).toHaveBeenCalled();
  });

  it('says so when the text was dropped for newer audio', async () => {
    vi.spyOn(demo, 'isDemoMode').mockReturnValue(false);
    const { transcribeWithCloudflare: transcribe } =
      await import('@/services/ai/client/cloudflare');
    (transcribe as Mock).mockResolvedValue({ text: 'old audio' });
    const params = makeParams({ transcript: makeTranscript(vi.fn(() => false)) });
    const { result } = renderHook(() => useTranscriptSource(params));
    await result.current.runT3();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalled();
  });
});
