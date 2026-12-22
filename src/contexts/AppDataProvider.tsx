import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import type {
  AppData,
  Clinician,
  Patient,
  Session,
  SessionStatus,
  Note,
  NoteTemplate,
  Exercise,
  PlanOfCare,
  Measurement,
  Settings,
} from '@/types';
import { toast } from 'sonner';
import { defaultAppData } from '@/schemas';
import { dataRepository, SAVE_BLOCKED_MESSAGE } from '@/services/DataRepository';
import { audioRepository } from '@/services/AudioRepository';
import { vault } from '@/lib/vault/vault';
import { STORAGE_KEYS } from '@/lib/storageKeys';
import { requestPersistentStorage } from '@/lib/persistentStorage';
import { useDebouncedSave } from '@/hooks/useDebouncedSave';
import { mergeAppData } from '@/services/mergeAppData';
import { downloadFile } from '@/utils/download';

type SliceUpdater<T> = T | ((prev: T) => T);

export interface AppDataContextValue {
  appData: AppData;
  updateClinicianSlice: (next: SliceUpdater<Clinician>) => void;
  updatePatientsSlice: (next: SliceUpdater<Patient[]>) => void;
  updateSessionsSlice: (next: SliceUpdater<Session[]>) => void;
  updateNotesSlice: (next: SliceUpdater<Note[]>) => void;
  updateTemplatesSlice: (next: SliceUpdater<NoteTemplate[]>) => void;
  updateExercisesSlice: (next: SliceUpdater<Exercise[]>) => void;
  updatePlansSlice: (next: SliceUpdater<PlanOfCare[]>) => void;
  updateMeasurementsSlice: (next: SliceUpdater<Measurement[]>) => void;
  updateSettingsSlice: (next: SliceUpdater<Settings>) => void;
  bulkUpdate: (patch: Partial<Omit<AppData, 'version' | 'lastModified'>>) => void;
  resetAll: () => void;
}

const AppDataContext = createContext<AppDataContextValue | null>(null);

/**
 * Finalize-gated audio retention (CONTEXT.md §Audio retention). Removes per-clip
 * audio for **finalized** sessions once `days` have elapsed since `finalizedAt`
 * (falling back to `updatedAt`); a session with neither is kept. Active/draft
 * sessions keep all clip audio regardless of age. Fire-and-forget per clip; all
 * deletes go through AudioRepository (vault boundary).
 */
export function purgeFinalizedAudio(
  sessions: AppData['sessions'],
  repo: { remove: (id: string) => Promise<void> },
  days: number,
  now: number = Date.now(),
): void {
  for (const session of sessions) {
    if (session.status !== 'finalized') continue;
    const anchor = session.finalizedAt ?? session.updatedAt;
    if (!Number.isFinite(anchor) || anchor <= 0) continue;
    if (now - anchor < days * 24 * 60 * 60 * 1000) continue;
    for (const clip of session.clips) {
      void repo.remove(clip.id);
    }
  }
}

/**
 * Clear recording chunks whose clipId is not in `activeClipIds`.
 * Orphans accumulate when a tab crashes mid-recording or a reset happens without stopping first.
 */
export async function purgeOrphanChunks(
  activeClipIds: Set<string>,
  repo: {
    listChunkSessionIds: () => Promise<string[]>;
    clearChunks: (id: string) => Promise<void>;
  },
): Promise<void> {
  let chunkIds: string[];
  try {
    chunkIds = await repo.listChunkSessionIds();
  } catch (err) {
    if (import.meta.env.DEV) {
      console.error('[AppDataProvider] Failed to list chunk session IDs for orphan purge:', err);
    }
    return;
  }
  for (const id of chunkIds) {
    if (!activeClipIds.has(id)) {
      void repo.clearChunks(id).catch((err: unknown) => {
        if (import.meta.env.DEV) {
          console.warn(`[AppDataProvider] Failed to clear orphaned chunks for clip ${id}:`, err);
        }
      });
    }
  }
}

function handleSaveError(err: unknown): void {
  if (import.meta.env.DEV) {
    console.error('[AppDataProvider] AppData save failed', err);
  }
  const msg = err instanceof Error ? err.message : '';
  if (msg === SAVE_BLOCKED_MESSAGE) {
    // Fixed id: one toast, not one per debounced save. The banner carries the actions.
    toast.error('Not saved. Resolve the warning at the top of the page first.', {
      id: 'save-blocked',
    });
  } else if (msg.includes('QuotaExceeded') || msg.includes('quota') || msg.includes('storage')) {
    toast.error(
      'Storage quota exceeded — your data could not be saved. Free up space or export a backup.',
    );
  } else if (msg.includes('vault') && msg.includes('another tab')) {
    toast.error(
      'Vault is open in another tab — save blocked. Close the other tab or lock the vault there.',
    );
  } else {
    toast.error('Failed to save data. Check the console for details.');
  }
}

const bannerStyle: CSSProperties = {
  padding: '10px 16px',
  fontSize: 'var(--text-base)',
  display: 'flex',
  alignItems: 'center',
  gap: 12,
};

const bannerButtonStyle: CSSProperties = {
  background: 'rgba(255,255,255,0.15)',
  border: 'none',
  color: 'inherit',
  borderRadius: 4,
  padding: '4px 10px',
  cursor: 'pointer',
  fontSize: 'var(--text-sm)',
};

/**
 * State that handlers can also read synchronously, so saves and cross-tab merges
 * see the same object React renders. (A custom hook because the react-hooks/refs
 * lint rejects these refs inline.)
 */
function useLiveAppData() {
  const [appData, setAppData] = useState<AppData | null>(null);
  const ref = useRef<AppData | null>(null);
  const commit = useCallback((next: AppData) => {
    ref.current = next;
    setAppData(next);
  }, []);
  const read = useCallback(() => ref.current, []);
  return [appData, commit, read] as const;
}

export function AppDataProvider({ children }: { children: ReactNode }) {
  const [appData, commit, read] = useLiveAppData();
  const [corruptWarning, setCorruptWarning] = useState(false);
  const [twoTabWarning, setTwoTabWarning] = useState(false);
  const [saveBlocked, setSaveBlocked] = useState(false);
  const [rawDownloaded, setRawDownloaded] = useState(false);
  const [pendingFresh, setPendingFresh] = useState(false);
  // What this tab last knows is in storage. Current state !== base means unsaved changes.
  const baseRef = useRef<AppData | null>(null);
  const reloadCountRef = useRef(0);

  const scheduleSave = useDebouncedSave<AppData>((next) => {
    // Saving while locked would write plaintext over the encrypted data.
    if (vault.isInitialized() && !vault.isUnlocked()) {
      toast.error('Not saved. The vault is locked. Reload the page to unlock it.', {
        id: 'vault-locked',
      });
      return;
    }
    const reloads = reloadCountRef.current;
    // shortcut: two tabs encrypting at the same instant can still overwrite each
    // other; add a Web Locks mutex around load-merge-save if that shows up.
    return dataRepository.save(next).then(() => {
      // A save started before a reload no longer describes the merge base.
      if (reloads === reloadCountRef.current) baseRef.current = next;
    }, handleSaveError);
  });
  // Request durable storage for every user (demo / unauthenticated / authenticated)
  // once at startup — the only defense against the browser evicting the cached
  // Whisper weights. Idempotent and best-effort. See ADR-0002.
  useEffect(() => {
    void requestPersistentStorage();
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const loaded = await dataRepository.load();
      if (cancelled) return;
      let data = loaded ?? defaultAppData();

      // Reset any sessions that were left in a transitional state (e.g. due to
      // a browser crash or tab close mid-recording / mid-transcription / mid-generation).
      const transitional: SessionStatus[] = ['recording', 'transcribing', 'generating'];
      const hasStuck = data.sessions.some((s) => transitional.includes(s.status));
      if (hasStuck) {
        data = {
          ...data,
          sessions: data.sessions.map((s) =>
            transitional.includes(s.status) ? { ...s, status: 'draft' as const } : s,
          ),
        };
        toast.info('One or more sessions were interrupted — reopened as drafts.');
      }

      // Includes the interrupted-session reset: it is derived, not a user edit, and
      // must not be merged over a tab that is still recording.
      baseRef.current = data;
      commit(data);
      if (dataRepository.hasCorruptData()) setCorruptWarning(true);
      setSaveBlocked(dataRepository.isSaveBlocked());
      if (vault.isTwoTabConflict()) setTwoTabWarning(true);

      const days = data.settings.retention.autoDeleteAudioAfterDays;
      if (days) purgeFinalizedAudio(data.sessions, audioRepository, days);

      // With unreadable data we don't know which chunks are orphans: keep them all.
      if (loaded || !(dataRepository.hasCorruptData() || dataRepository.isSaveBlocked())) {
        const activeClipIds = new Set(data.sessions.flatMap((s) => s.clips.map((c) => c.id)));
        void purgeOrphanChunks(activeClipIds, audioRepository);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [commit]);

  useEffect(() => {
    return vault.onConflictChange((conflicted) => {
      setTwoTabWarning(conflicted);
    });
  }, []);

  // Reload state when another tab writes to localStorage so tabs don't
  // overwrite each other with stale in-memory copies. The `storage` event
  // fires on every tab *except* the one that wrote.
  useEffect(() => {
    let cancelled = false;
    let latest = 0;
    let pendingBase: AppData | null = null;
    const handler = (e: StorageEvent) => {
      if (e.key !== STORAGE_KEYS.appData || e.newValue === null) return;
      // Read before load() yields: a save finishing meanwhile would move baseRef
      // and make unsaved changes look clean.
      pendingBase ??= baseRef.current;
      const seq = ++latest;
      void (async () => {
        const reloaded = await dataRepository.load();
        if (cancelled || seq !== latest) return;
        const base = pendingBase;
        pendingBase = null;
        setSaveBlocked(dataRepository.isSaveBlocked());
        if (dataRepository.hasCorruptData()) setCorruptWarning(true);
        // The stored string changed, so an earlier download no longer covers it.
        setRawDownloaded(false);
        if (!reloaded) return;
        const local = read();
        reloadCountRef.current += 1;
        baseRef.current = reloaded;
        if (!local || !base || local === base) {
          commit(reloaded);
          return;
        }
        const merged = mergeAppData(base, local, reloaded);
        commit(merged);
        scheduleSave(merged); // replaces any waiting save of the stale state
      })();
    };
    window.addEventListener('storage', handler);
    return () => {
      cancelled = true;
      window.removeEventListener('storage', handler);
    };
  }, [commit, read, scheduleSave]);

  const merge = useCallback(
    <K extends keyof AppData>(key: K, value: SliceUpdater<AppData[K]>) => {
      const current = read();
      if (!current) return;
      const resolved =
        typeof value === 'function'
          ? (value as (p: AppData[K]) => AppData[K])(current[key])
          : value;
      const prev = read()!; // re-read: the updater may itself have written
      if (Object.is(resolved, prev[key])) return;
      const next = { ...prev, [key]: resolved, lastModified: Date.now() };
      commit(next);
      scheduleSave(next);
    },
    [commit, read, scheduleSave],
  );

  const bulkUpdate = useCallback(
    (patch: Partial<Omit<AppData, 'version' | 'lastModified'>>) => {
      const prev = read();
      if (!prev) return;
      const filtered: Partial<AppData> = {};
      let changed = false;
      for (const key of Object.keys(patch) as (keyof typeof patch)[]) {
        const value = patch[key];
        if (value === undefined) continue;
        if (Object.is(value, prev[key])) continue;
        Object.assign(filtered, { [key]: value });
        changed = true;
      }
      if (!changed) return;
      const next: AppData = { ...prev, ...filtered, lastModified: Date.now() };
      commit(next);
      scheduleSave(next);
    },
    [commit, read, scheduleSave],
  );

  const resetAll = useCallback(() => {
    const fresh = defaultAppData();
    commit(fresh);
    setSaveBlocked(dataRepository.isSaveBlocked());
    setCorruptWarning(dataRepository.hasCorruptData());
    scheduleSave(fresh);
  }, [commit, scheduleSave]);

  const value = useMemo<AppDataContextValue | null>(() => {
    if (!appData) return null;
    return {
      appData,
      updateClinicianSlice: (next) => merge('clinician', next),
      updatePatientsSlice: (next) => merge('patients', next),
      updateSessionsSlice: (next) => merge('sessions', next),
      updateNotesSlice: (next) => merge('notes', next),
      updateTemplatesSlice: (next) => merge('templates', next),
      updateExercisesSlice: (next) => merge('exercises', next),
      updatePlansSlice: (next) => merge('plans', next),
      updateMeasurementsSlice: (next) => merge('measurements', next),
      updateSettingsSlice: (next) => merge('settings', next),
      bulkUpdate,
      resetAll,
    };
  }, [appData, merge, bulkUpdate, resetAll]);

  if (!value) {
    return (
      <div
        style={{
          minHeight: '100vh',
          background: 'var(--color-pt-bg, #fafafa)',
          display: 'grid',
          placeItems: 'center',
          color: 'var(--color-pt-text-2, #666)',
          fontSize: 'var(--text-base)',
        }}
      >
        Loading…
      </div>
    );
  }

  const downloadRaw = () => {
    const raw = dataRepository.getRaw();
    if (raw !== null) {
      downloadFile('ptscribe-unreadable-data.txt', raw, 'text/plain');
    }
    setRawDownloaded(true);
  };

  const startFresh = () => {
    setPendingFresh(false);
    dataRepository.unblockSave();
    setSaveBlocked(false);
    setCorruptWarning(false);
    scheduleSave(value.appData);
  };

  return (
    <AppDataContext.Provider value={value}>
      <div style={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 9999 }}>
        {saveBlocked && (
          <div role="alert" style={{ ...bannerStyle, background: '#7f1d1d', color: '#fef2f2' }}>
            <span style={{ flex: 1 }}>
              {pendingFresh
                ? 'Replace the unreadable saved data with what is in the app now?'
                : 'Your saved data could not be read or backed up. Nothing you do now is being saved. Download the original first, then start fresh.'}
            </span>
            <button
              type="button"
              onClick={pendingFresh ? () => setPendingFresh(false) : downloadRaw}
              style={bannerButtonStyle}
            >
              {pendingFresh ? 'Cancel' : 'Download'}
            </button>
            <button
              type="button"
              onClick={pendingFresh ? startFresh : () => setPendingFresh(true)}
              disabled={!rawDownloaded}
              style={{
                ...bannerButtonStyle,
                ...(!rawDownloaded && { opacity: 0.5, cursor: 'not-allowed' }),
              }}
            >
              {pendingFresh ? 'Yes, start fresh' : 'Start fresh'}
            </button>
          </div>
        )}
        {corruptWarning && !saveBlocked && (
          <div role="alert" style={{ ...bannerStyle, background: '#7f1d1d', color: '#fef2f2' }}>
            <span style={{ flex: 1 }}>
              Your saved data could not be loaded and has been reset. A backup of the corrupt data
              has been preserved under <code>ptnotes.appData.corrupt</code> in localStorage.
            </span>
            <button
              type="button"
              onClick={() => {
                dataRepository.clearCorruptData();
                setCorruptWarning(false);
              }}
              style={bannerButtonStyle}
            >
              Dismiss
            </button>
          </div>
        )}
        {twoTabWarning && (
          <div role="alert" style={{ ...bannerStyle, background: '#78350f', color: '#fffbeb' }}>
            <span style={{ flex: 1 }}>
              Encryption vault is open in another tab. Saving is blocked here to prevent data
              corruption. Close the other tab or lock the vault there first.
            </span>
          </div>
        )}
      </div>
      {children}
    </AppDataContext.Provider>
  );
}

export function useAppData(): AppDataContextValue {
  const ctx = useContext(AppDataContext);
  if (!ctx) throw new Error('useAppData must be used within AppDataProvider');
  return ctx;
}
