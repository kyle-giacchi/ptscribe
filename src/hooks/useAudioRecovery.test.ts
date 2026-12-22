import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { audioRepository } from '@/services/AudioRepository';
import { abortNextPutAfterSuccess } from '@/test/abortNextPut';
import type { Session, SessionClip } from '@/types';

const h = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast: h }));

import { useAudioRecovery } from './useAudioRecovery';

/** Mounts the hook on one clip and returns the live clip plus the patch spy. */
function recover(clip: Partial<SessionClip>) {
  let clips = [{ id: crypto.randomUUID(), status: 'failed', ...clip } as SessionClip];
  const patchClips = vi.fn((mapper: (c: SessionClip[]) => SessionClip[]) => {
    clips = mapper(clips);
  });
  const session = { id: 's1', clips } as Session;
  const { unmount } = renderHook(() => useAudioRecovery('s1', session, patchClips));
  return { clip: () => clips[0], patchClips, unmount };
}

beforeEach(async () => {
  vi.clearAllMocks();
  await audioRepository.clear();
});

describe('useAudioRecovery', () => {
  it('rebuilds a failed clip from its chunks, even after the page is left', async () => {
    await audioRepository.appendChunk('a', 0, new Blob(['audio']));
    const r = recover({ id: 'a', errorMessage: 'Not enough device storage.' });
    r.unmount();

    await waitFor(() => expect(r.clip().status).toBe('ready'));
    expect(r.clip().errorMessage).toBeUndefined();
    expect((await audioRepository.load('a'))?.size).toBe(5);
    expect(await audioRepository.hasChunks('a')).toBe(false);
  });

  it('prefers audio that is already saved and clears the leftover chunks', async () => {
    await audioRepository.save('b', new Blob(['complete audio']));
    await audioRepository.appendChunk('b', 0, new Blob(['part']));
    const r = recover({ id: 'b', status: 'pending' });

    await waitFor(() => expect(r.clip().status).toBe('ready'));
    expect((await audioRepository.load('b'))?.size).toBe(14);
    expect(await audioRepository.hasChunks('b')).toBe(false);
  });

  it('leaves an already-failed clip with nothing to recover alone and silent', async () => {
    const load = vi.spyOn(audioRepository, 'loadChunks');
    const r = recover({ errorMessage: 'original' });

    await waitFor(() => expect(load).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(r.patchClips).not.toHaveBeenCalled();
    expect(h.error).not.toHaveBeenCalled();
    load.mockRestore();
  });

  it('keeps the chunks and says the audio is still here when the save fails', async () => {
    await audioRepository.appendChunk('c', 0, new Blob(['audio']));
    const restore = abortNextPutAfterSuccess();
    const r = recover({ id: 'c', status: 'pending' });

    await waitFor(() => expect(r.clip().status).toBe('failed'));
    restore();
    expect(r.clip().errorMessage).toMatch(/still on this device/);
    expect(await audioRepository.hasChunks('c')).toBe(true);
  });
});
