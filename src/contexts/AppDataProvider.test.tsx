import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { render, act, screen, waitFor, fireEvent } from '@testing-library/react';
import {
  AppDataProvider,
  useAppData,
  purgeFinalizedAudio,
  purgeOrphanChunks,
} from './AppDataProvider';
import { defaultAppData } from '@/schemas';
import { dataRepository } from '@/services/DataRepository';
import { audioRepository } from '@/services/AudioRepository';
import { vault } from '@/lib/vault/vault';
import { STORAGE_KEYS } from '@/lib/storageKeys';
import { toast } from 'sonner';
import type { AppData } from '@/types';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn() } }));

// ─── helpers ──────────────────────────────────────────────────────────────────

function Probe({ onReady }: { onReady: (api: ReturnType<typeof useAppData>) => void }) {
  const api = useAppData();
  onReady(api);
  return null;
}

async function renderProviderAndAwait(): Promise<ReturnType<typeof useAppData>> {
  let api: ReturnType<typeof useAppData> | null = null;
  render(
    <AppDataProvider>
      <Probe onReady={(a) => (api = a)} />
    </AppDataProvider>,
  );
  await waitFor(() => expect(api).not.toBeNull());
  return api as unknown as ReturnType<typeof useAppData>;
}

// Captured by the onConflictChange spy so tests can trigger vault conflict events.
let capturedConflictCb: ((conflicted: boolean) => void) | null = null;

// ─── provider tests ────────────────────────────────────────────────────────────

describe('AppDataProvider', () => {
  beforeEach(() => {
    localStorage.clear();
    capturedConflictCb = null;
    vi.clearAllMocks();

    vi.spyOn(vault, 'isTwoTabConflict').mockReturnValue(false);
    vi.spyOn(vault, 'onConflictChange').mockImplementation((cb) => {
      capturedConflictCb = cb;
      return () => {};
    });
    // Prevent real IDB calls in every test; individual tests override as needed.
    vi.spyOn(audioRepository, 'listChunkSessionIds').mockResolvedValue([]);
    vi.spyOn(audioRepository, 'remove').mockResolvedValue(undefined);
    vi.spyOn(audioRepository, 'clearChunks').mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // ── initial load ─────────────────────────────────────────────────────────────

  it('initializes with default data when storage is empty', async () => {
    const api = await renderProviderAndAwait();
    expect(api.appData.version).toBe(defaultAppData().version);
  });

  it('renders the loading screen until data resolves', async () => {
    // Block load so the loading screen is visible.
    let resolveLoad!: (v: AppData | null) => void;
    vi.spyOn(dataRepository, 'load').mockReturnValue(new Promise((r) => (resolveLoad = r)));

    render(
      <AppDataProvider>
        <div data-testid="child" />
      </AppDataProvider>,
    );

    expect(screen.getByText('Loading…')).toBeInTheDocument();
    expect(screen.queryByTestId('child')).toBeNull();

    await act(async () => resolveLoad(null));

    await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
    expect(screen.getByTestId('child')).toBeInTheDocument();
  });

  // ── warning banners ───────────────────────────────────────────────────────────

  it('shows the corrupt-data banner when hasCorruptData returns true', async () => {
    vi.spyOn(dataRepository, 'hasCorruptData').mockReturnValue(true);

    render(
      <AppDataProvider>
        <div />
      </AppDataProvider>,
    );

    await waitFor(() => expect(screen.getByText(/could not be loaded/)).toBeInTheDocument());
  });

  it('dismiss button hides the corrupt-data banner and calls clearCorruptData', async () => {
    vi.spyOn(dataRepository, 'hasCorruptData').mockReturnValue(true);
    const clearSpy = vi.spyOn(dataRepository, 'clearCorruptData').mockImplementation(() => {});

    render(
      <AppDataProvider>
        <div />
      </AppDataProvider>,
    );
    await waitFor(() => screen.getByRole('button', { name: /dismiss/i }));

    fireEvent.click(screen.getByRole('button', { name: /dismiss/i }));

    await waitFor(() => expect(screen.queryByText(/could not be loaded/)).toBeNull());
    expect(clearSpy).toHaveBeenCalledTimes(1);
  });

  it('shows the two-tab banner when isTwoTabConflict returns true on load', async () => {
    vi.spyOn(vault, 'isTwoTabConflict').mockReturnValue(true);

    render(
      <AppDataProvider>
        <div />
      </AppDataProvider>,
    );

    await waitFor(() => expect(screen.getByText(/open in another tab/)).toBeInTheDocument());
  });

  it('tracks vault conflict changes through onConflictChange subscription', async () => {
    render(
      <AppDataProvider>
        <div />
      </AppDataProvider>,
    );
    await waitFor(() => expect(capturedConflictCb).not.toBeNull());

    // Trigger a conflict.
    act(() => capturedConflictCb!(true));
    await waitFor(() => expect(screen.getByText(/open in another tab/)).toBeInTheDocument());

    // Clear the conflict.
    act(() => capturedConflictCb!(false));
    await waitFor(() => expect(screen.queryByText(/open in another tab/)).toBeNull());
  });

  it('renders both banners simultaneously when corrupt and twoTab are both active', async () => {
    vi.spyOn(dataRepository, 'hasCorruptData').mockReturnValue(true);
    vi.spyOn(vault, 'isTwoTabConflict').mockReturnValue(true);

    render(
      <AppDataProvider>
        <div />
      </AppDataProvider>,
    );

    await waitFor(() => {
      expect(screen.getAllByRole('alert')).toHaveLength(2);
    });
  });

  it('blocked save: banner offers a download, then Start fresh lifts the block', async () => {
    localStorage.setItem(STORAGE_KEYS.appData, '{ "garbage": true }');
    const realSetItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k, v) {
      if (k === STORAGE_KEYS.appDataCorrupt) throw new DOMException('full', 'QuotaExceededError');
      realSetItem.call(this, k, v);
    });
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const clearChunks = vi.spyOn(audioRepository, 'clearChunks');
    vi.mocked(audioRepository.listChunkSessionIds).mockResolvedValue(['wal']);

    const api = await renderProviderAndAwait();
    expect(screen.getByRole('alert')).toHaveTextContent('Nothing you do now is being saved');
    const startFresh = screen.getByRole('button', { name: 'Start fresh' });
    expect(startFresh).toBeDisabled();
    expect(clearChunks).not.toHaveBeenCalled();

    act(() => api.updateClinicianSlice({ ...api.appData.clinician, name: 'typed' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Not saved'), {
        id: 'save-blocked',
      }),
    );
    expect(localStorage.getItem(STORAGE_KEYS.appData)).toBe('{ "garbage": true }');

    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    expect(click).toHaveBeenCalled();
    fireEvent.click(startFresh);
    expect(localStorage.getItem(STORAGE_KEYS.appData)).toBe('{ "garbage": true }');
    fireEvent.click(screen.getByRole('button', { name: 'Yes, start fresh' }));
    expect(screen.queryByRole('alert')).toBeNull();
    await waitFor(() => expect(localStorage.getItem(STORAGE_KEYS.appData)).toContain('typed'));
  });

  // ── slice mutations ───────────────────────────────────────────────────────────

  it('debounces writes to localStorage', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = await renderProviderAndAwait();
    act(() => api.updateClinicianSlice({ ...api.appData.clinician, name: 'Dr. Test' }));
    expect(await dataRepository.load()).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(350);
    });
    vi.useRealTimers();
    await waitFor(async () => {
      const loaded = await dataRepository.load();
      expect(loaded?.clinician.name).toBe('Dr. Test');
    });
  });

  it('coalesces rapid writes into a single save', async () => {
    const api = await renderProviderAndAwait();
    const saveSpy = vi.spyOn(dataRepository, 'save');
    vi.useFakeTimers({ shouldAdvanceTime: true });
    act(() => api.updateClinicianSlice({ ...api.appData.clinician, name: 'A' }));
    act(() => vi.advanceTimersByTime(100));
    act(() => api.updateClinicianSlice({ ...api.appData.clinician, name: 'B' }));
    act(() => vi.advanceTimersByTime(100));
    act(() => api.updateClinicianSlice({ ...api.appData.clinician, name: 'C' }));
    expect(saveSpy).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(350));
    vi.useRealTimers();
    await waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(1));
    saveSpy.mockRestore();
  });

  it('function-form updater receives the current slice value as prev', async () => {
    const api = await renderProviderAndAwait();
    let capturedPrev: AppData['patients'] | null = null;

    act(() => {
      api.updatePatientsSlice((prev) => {
        capturedPrev = prev;
        return prev; // identity — no re-render or save triggered
      });
    });

    expect(capturedPrev).toBe(api.appData.patients);
  });

  it('bulkUpdate applies multiple fields in a single debounced save', async () => {
    const saveSpy = vi.spyOn(dataRepository, 'save');
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = await renderProviderAndAwait();

    const newClinician = { ...api.appData.clinician, name: 'Dr. Bulk' };
    const newNotes = [{ id: 'n1' } as AppData['notes'][0]];
    act(() => api.bulkUpdate({ clinician: newClinician, notes: newNotes }));

    await act(async () => {
      vi.advanceTimersByTime(350);
    });
    vi.useRealTimers();

    await waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(1));
    const saved = saveSpy.mock.calls[0][0];
    expect(saved.clinician.name).toBe('Dr. Bulk');
    expect(saved.notes).toEqual(newNotes);
    saveSpy.mockRestore();
  });

  it('bulkUpdate skips unchanged fields and does not trigger a save', async () => {
    const saveSpy = vi.spyOn(dataRepository, 'save');
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = await renderProviderAndAwait();

    // Pass the exact same reference — no diff.
    act(() => api.bulkUpdate({ clinician: api.appData.clinician }));
    act(() => vi.advanceTimersByTime(350));
    vi.useRealTimers();

    expect(saveSpy).not.toHaveBeenCalled();
    saveSpy.mockRestore();
  });

  it('resetAll resets state to defaults and triggers a save', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = await renderProviderAndAwait();
    const saveSpy = vi.spyOn(dataRepository, 'save');

    act(() => api.resetAll());
    await act(async () => {
      vi.advanceTimersByTime(350);
    });
    vi.useRealTimers();

    await waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(1));
    const saved = saveSpy.mock.calls[0][0];
    // defaultAppData produces empty clinical data — timestamps differ per call so avoid toEqual.
    expect(saved.notes).toHaveLength(0);
    expect(saved.sessions).toHaveLength(0);
    saveSpy.mockRestore();
  });

  // ── save error toasts ─────────────────────────────────────────────────────────

  it('shows the quota toast when a save fails with QuotaExceeded', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = await renderProviderAndAwait();
    vi.spyOn(dataRepository, 'save').mockRejectedValue(
      new Error('QuotaExceededError: storage full'),
    );

    act(() => api.updateClinicianSlice({ ...api.appData.clinician, name: 'x' }));
    await act(async () => {
      vi.advanceTimersByTime(350);
    });
    vi.useRealTimers();

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Storage quota exceeded')),
    );
  });

  it('shows the vault-conflict toast when a save fails with the two-tab vault error', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = await renderProviderAndAwait();
    vi.spyOn(dataRepository, 'save').mockRejectedValue(
      new Error('vault: open in another tab — save blocked'),
    );

    act(() => api.updateClinicianSlice({ ...api.appData.clinician, name: 'x' }));
    await act(async () => {
      vi.advanceTimersByTime(350);
    });
    vi.useRealTimers();

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringContaining('Vault is open in another tab'),
      ),
    );
  });

  it('shows the generic save-failure toast for unexpected errors', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = await renderProviderAndAwait();
    vi.spyOn(dataRepository, 'save').mockRejectedValue(new Error('disk I/O error'));

    act(() => api.updateClinicianSlice({ ...api.appData.clinician, name: 'x' }));
    await act(async () => {
      vi.advanceTimersByTime(350);
    });
    vi.useRealTimers();

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Failed to save data')),
    );
  });

  // ── writes from another tab ──────────────────────────────────────────────────

  const patient = (id: string) => ({
    id,
    firstName: id,
    lastName: '',
    status: 'active' as const,
    createdAt: 1,
    updatedAt: 1,
  });

  /** Another tab saves `data` and this tab gets the storage event. */
  function otherTabWrites(data: AppData) {
    const raw = JSON.stringify(data);
    localStorage.setItem(STORAGE_KEYS.appData, raw);
    window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEYS.appData, newValue: raw }));
  }

  async function renderLive() {
    let api!: ReturnType<typeof useAppData>;
    render(
      <AppDataProvider>
        <Probe onReady={(a) => (api = a)} />
      </AppDataProvider>,
    );
    await waitFor(() => expect(api).toBeDefined());
    return () => api;
  }

  const patientIds = (data: AppData | null) => data?.patients.map((p) => p.id) ?? [];

  it('a tab with unsaved changes ends up with both sets of changes, in state and storage', async () => {
    const api = await renderLive();
    const theirs = structuredClone(api().appData);
    theirs.patients.push(patient('theirs'));

    act(() => api().updatePatientsSlice((prev) => [...prev, patient('mine')]));
    await act(async () => otherTabWrites(theirs));

    expect(patientIds(api().appData)).toEqual(expect.arrayContaining(['mine', 'theirs']));
    await waitFor(async () =>
      expect(patientIds(await dataRepository.load())).toEqual(
        expect.arrayContaining(['mine', 'theirs']),
      ),
    );
  });

  it('keeps local changes when their save finishes while the other tab is being read', async () => {
    const api = await renderLive();
    const theirs = structuredClone(api().appData);
    theirs.patients.push(patient('theirs'));
    const save = vi.spyOn(dataRepository, 'save');
    act(() => api().updatePatientsSlice((prev) => [...prev, patient('mine')]));

    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    vi.spyOn(dataRepository, 'load').mockImplementationOnce(async () => {
      await gate;
      return theirs;
    });
    act(() => otherTabWrites(theirs));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    await act(async () => release());

    expect(patientIds(api().appData)).toEqual(expect.arrayContaining(['mine', 'theirs']));
  });

  it('a tab with no unsaved changes takes the other tab’s data and does not write back', async () => {
    const api = await renderLive();
    act(() => api().updatePatientsSlice((prev) => [...prev, patient('mine')]));
    await waitFor(async () => expect(patientIds(await dataRepository.load())).toContain('mine'));
    const theirs = structuredClone(api().appData);
    theirs.patients = [patient('theirs')];
    const save = vi.spyOn(dataRepository, 'save');

    await act(async () => otherTabWrites(theirs));
    await act(() => new Promise((r) => setTimeout(r, 350)));

    expect(patientIds(api().appData)).toEqual(['theirs']);
    expect(save).not.toHaveBeenCalled();
  });

  it('does not treat the interrupted-session reset as a change to merge over a recording tab', async () => {
    const recording = defaultAppData();
    recording.sessions = [
      {
        id: 's1',
        patientId: recording.patients[0].id,
        type: 'follow_up',
        date: 1,
        status: 'recording',
        transcript: '',
        clips: [],
        createdAt: 1,
        updatedAt: 1,
      } as unknown as AppData['sessions'][number],
    ];
    vi.spyOn(dataRepository, 'load').mockImplementation(async () => structuredClone(recording));
    const api = await renderLive();
    expect(api().appData.sessions[0].status).toBe('draft');

    await act(async () => otherTabWrites(recording));

    expect(api().appData.sessions[0].status).toBe('recording');
  });

  it('never writes while an initialized vault is locked', async () => {
    const api = await renderLive();
    vi.spyOn(vault, 'isInitialized').mockReturnValue(true);
    vi.spyOn(vault, 'isUnlocked').mockReturnValue(false);
    const save = vi.spyOn(dataRepository, 'save');

    act(() => api().updatePatientsSlice((prev) => [...prev, patient('mine')]));
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);

    expect(save).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('vault is locked'), {
      id: 'vault-locked',
    });
  });

  // ── hook guard ───────────────────────────────────────────────────────────────

  it('useAppData throws when used outside AppDataProvider', () => {
    function Naked() {
      useAppData();
      return null;
    }
    expect(() => render(<Naked />)).toThrow('useAppData must be used within AppDataProvider');
  });
});

// ─── purgeFinalizedAudio (pure unit tests — no rendering) ─────────────────────

describe('purgeFinalizedAudio', () => {
  it('NEVER removes clips for a non-finalized session, even with old clips (core bug guard)', () => {
    const remove = vi.fn().mockResolvedValue(undefined);
    const sessions = [
      { status: 'draft', clips: [{ id: 'old-clip', createdAt: 1 }] },
      { status: 'ready', clips: [{ id: 'ready-clip', createdAt: 1 }] },
      { status: 'recording', clips: [{ id: 'rec-clip', createdAt: 1 }] },
    ] as unknown as AppData['sessions'];

    purgeFinalizedAudio(sessions, { remove }, 7);

    expect(remove).not.toHaveBeenCalled();
  });

  it('removes every clip for a finalized session', () => {
    const remove = vi.fn().mockResolvedValue(undefined);
    const sessions = [
      {
        status: 'finalized',
        finalizedAt: 1000,
        clips: [
          { id: 'a', createdAt: 1 },
          { id: 'b', createdAt: 2 },
        ],
      },
    ] as unknown as AppData['sessions'];

    purgeFinalizedAudio(sessions, { remove }, 7);

    expect(remove).toHaveBeenCalledWith('a');
    expect(remove).toHaveBeenCalledWith('b');
    expect(remove).toHaveBeenCalledTimes(2);
  });

  const DAY = 24 * 60 * 60 * 1000;
  const anchored = (fields: object) =>
    [
      { status: 'finalized', clips: [{ id: 'c', createdAt: 1 }], ...fields },
    ] as unknown as AppData['sessions'];

  it.each([
    ['one ms before the period ends', 7 * DAY - 1, 0],
    ['exactly at the end of the period', 7 * DAY, 1],
    ['after the period', 8 * DAY, 1],
  ])('honours the day count: %s', (_label, elapsed, calls) => {
    const remove = vi.fn().mockResolvedValue(undefined);
    purgeFinalizedAudio(
      anchored({ finalizedAt: 1000, updatedAt: 1 }),
      { remove },
      7,
      1000 + elapsed,
    );
    expect(remove).toHaveBeenCalledTimes(calls);
  });

  it('falls back to updatedAt when finalizedAt is absent', () => {
    const remove = vi.fn().mockResolvedValue(undefined);
    const sessions = anchored({ updatedAt: 1000 });
    purgeFinalizedAudio(sessions, { remove }, 7, 1000 + 7 * DAY - 1);
    expect(remove).not.toHaveBeenCalled();
    purgeFinalizedAudio(sessions, { remove }, 7, 1000 + 7 * DAY);
    expect(remove).toHaveBeenCalledWith('c');
  });

  it.each([{}, { finalizedAt: NaN, updatedAt: 1 }, { updatedAt: 0 }])(
    'never deletes without a valid anchor: %o',
    (fields) => {
      const remove = vi.fn();
      purgeFinalizedAudio(anchored(fields), { remove }, 7, 100 * DAY);
      expect(remove).not.toHaveBeenCalled();
    },
  );

  it('purges only the finalized sessions in a mixed set', () => {
    const remove = vi.fn().mockResolvedValue(undefined);
    const sessions = [
      { status: 'finalized', updatedAt: 1, clips: [{ id: 'fin-a', createdAt: 1 }] },
      { status: 'draft', clips: [{ id: 'draft-b', createdAt: 1 }] },
      { status: 'finalized', updatedAt: 1, clips: [{ id: 'fin-c', createdAt: 1 }] },
    ] as unknown as AppData['sessions'];

    purgeFinalizedAudio(sessions, { remove }, 7);

    expect(remove).toHaveBeenCalledWith('fin-a');
    expect(remove).toHaveBeenCalledWith('fin-c');
    expect(remove).not.toHaveBeenCalledWith('draft-b');
    expect(remove).toHaveBeenCalledTimes(2);
  });

  it('handles an empty sessions array without error', () => {
    const remove = vi.fn();
    purgeFinalizedAudio([], { remove }, 7);
    expect(remove).not.toHaveBeenCalled();
  });
});

// ─── purgeOrphanChunks (pure unit tests — no rendering) ───────────────────────

describe('purgeOrphanChunks', () => {
  it('clears chunk IDs that are absent from activeClipIds', async () => {
    const clearChunks = vi.fn().mockResolvedValue(undefined);
    const listChunkSessionIds = vi.fn().mockResolvedValue(['active-id', 'orphan-id']);

    await purgeOrphanChunks(new Set(['active-id']), { listChunkSessionIds, clearChunks });

    expect(clearChunks).toHaveBeenCalledWith('orphan-id');
    expect(clearChunks).not.toHaveBeenCalledWith('active-id');
  });

  it('does not call clearChunks when all chunk IDs belong to active clips', async () => {
    const clearChunks = vi.fn().mockResolvedValue(undefined);
    const listChunkSessionIds = vi.fn().mockResolvedValue(['active-id']);

    await purgeOrphanChunks(new Set(['active-id']), { listChunkSessionIds, clearChunks });

    expect(clearChunks).not.toHaveBeenCalled();
  });

  it('does nothing when there are no chunks at all', async () => {
    const clearChunks = vi.fn();
    const listChunkSessionIds = vi.fn().mockResolvedValue([]);

    await purgeOrphanChunks(new Set(['x', 'y']), { listChunkSessionIds, clearChunks });

    expect(clearChunks).not.toHaveBeenCalled();
  });

  it('resolves without throwing when listChunkSessionIds rejects', async () => {
    const clearChunks = vi.fn();
    const listChunkSessionIds = vi.fn().mockRejectedValue(new Error('IDB unavailable'));

    await expect(
      purgeOrphanChunks(new Set(), { listChunkSessionIds, clearChunks }),
    ).resolves.toBeUndefined();

    expect(clearChunks).not.toHaveBeenCalled();
  });
});
