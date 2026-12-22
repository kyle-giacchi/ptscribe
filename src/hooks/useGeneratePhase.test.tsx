import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useGeneratePhase, type UseGeneratePhaseParams } from './useGeneratePhase';
import type { GenerateNoteResult } from '@/services/ai/generate';
import { noteMatchesInputs } from '@/services/note/staleness';
import { MAX_GENERATES_PER_SESSION } from '@/types';
import type { NoteTemplate, Patient, Session, Settings } from '@/types';

const updateNote = vi.fn();
const addNote = vi.fn();
const finalizeNote = vi.fn();
const unfinalizeNote = vi.fn();

vi.mock('@/contexts/NotesProvider', () => ({
  useNotes: () => ({ addNote, updateNote, finalizeNote, unfinalizeNote, notes: [] }),
}));

vi.mock('@/services/ai/generate', () => ({
  generateNote: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));

import { generateNote } from '@/services/ai/generate';
import { toast } from 'sonner';

const mockGenerate = vi.mocked(generateNote);

function makeResult(): GenerateNoteResult {
  return {
    sections: [{ key: 'subjective', label: 'Subjective', body: 'Patient reports improvement.' }],
    rawText: '{"subjective":"Patient reports improvement."}',
    debugPrompts: { model: 'claude-sonnet-4-6', system: 's', modifierBlock: '', user: 'u' },
    keyReport: {
      matched: ['subjective'],
      returned: ['subjective'],
      expected: ['subjective'],
      missing: [],
      unexpected: [],
      emptyMatched: [],
    },
  };
}

function makeSession(overrides: Partial<Session> = {}): Session {
  const now = 1_000;
  return {
    id: 'sess-1',
    patientId: 'pat-1',
    type: 'follow_up',
    date: now,
    status: 'draft',
    clips: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

const template = {
  id: 'tpl-1',
  format: 'soap',
  sections: [{ key: 'subjective', label: 'Subjective' }],
} as unknown as NoteTemplate;
const patient = { id: 'pat-1', firstName: 'A', lastName: 'B' } as unknown as Patient;
const settings = {
  ai: { generation: { provider: 'anthropic', model: 'claude-sonnet-4-6' } },
} as unknown as Settings;

const allowGuard: UseGeneratePhaseParams['checkActionGuard'] = () => ({ allowed: true });

function makeParams(overrides: Partial<UseGeneratePhaseParams> = {}): UseGeneratePhaseParams {
  return {
    session: makeSession(),
    patient,
    note: undefined,
    template,
    transcript: 'A real transcript with content.',
    settings,
    patchSession: vi.fn(),
    dispatch: vi.fn(),
    checkActionGuard: vi.fn(allowGuard),
    runSignal: () => new AbortController().signal,
    recordAction: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  mockGenerate.mockResolvedValue(makeResult());
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('useGeneratePhase — persisted generate cap', () => {
  it('blocks generation when session.generateCount has reached MAX_GENERATES_PER_SESSION', async () => {
    const params = makeParams({
      session: makeSession({ generateCount: MAX_GENERATES_PER_SESSION }),
    });
    const { result } = renderHook(() => useGeneratePhase(params));

    await act(async () => {
      await result.current.run('replace');
    });

    expect(mockGenerate).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringContaining(`${MAX_GENERATES_PER_SESSION} per session`),
    );
    // No status patch — the run bailed before dispatching/patching 'generating'.
    expect(params.patchSession).not.toHaveBeenCalled();
  });

  it('increments generateCount by exactly 1, folded into the terminal success patch', async () => {
    const params = makeParams({ session: makeSession({ generateCount: 0 }) });
    const { result } = renderHook(() => useGeneratePhase(params));

    await act(async () => {
      await result.current.run('replace');
    });

    const patch = vi.mocked(params.patchSession);
    // The terminal success patch carries BOTH status:'ready' and generateCount:1
    // in a single object — a separate increment patch would clobber status.
    const terminal = patch.mock.calls.find(([p]) => p.status === 'ready');
    expect(terminal).toBeDefined();
    expect(terminal![0]).toMatchObject({ status: 'ready', generateCount: 1 });

    // No patchSession call sets generateCount without also carrying status (no clobber).
    const orphanIncrement = patch.mock.calls.find(
      ([p]) => p.generateCount !== undefined && p.status === undefined,
    );
    expect(orphanIncrement).toBeUndefined();
  });

  it('counts from the persisted value, not from zero', async () => {
    const params = makeParams({ session: makeSession({ generateCount: 4 }) });
    const { result } = renderHook(() => useGeneratePhase(params));

    await act(async () => {
      await result.current.run('replace');
    });

    const patch = vi.mocked(params.patchSession);
    const terminal = patch.mock.calls.find(([p]) => p.status === 'ready');
    expect(terminal![0]).toMatchObject({ generateCount: 5 });
  });
});

describe('useGeneratePhase — finalize stamps finalizedAt', () => {
  it('stamps finalizedAt alongside status:finalized in a single patch', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(777_000);
    const params = makeParams();
    const { result } = renderHook(() => useGeneratePhase(params));

    act(() => result.current.finalize());

    expect(params.patchSession).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'finalized', finalizedAt: 777_000 }),
    );
    now.mockRestore();
  });

  it('clears finalizedAt when a finalized session is re-opened', () => {
    const params = makeParams({
      note: { id: 'note-1', sections: [] } as never,
      session: makeSession({ status: 'finalized', finalizedAt: 777_000 }),
    });
    const { result } = renderHook(() => useGeneratePhase(params));

    act(() => result.current.unfinalize());

    expect(params.patchSession).toHaveBeenCalledWith({ status: 'ready', finalizedAt: undefined });
  });
});

describe('useGeneratePhase — finalize compaction', () => {
  const clip = {
    id: 'c1',
    index: 0,
    durationSec: 1,
    status: 'ready' as const,
    t1Transcript: 'live',
    createdAt: 1,
    updatedAt: 1,
  };
  const session = () =>
    makeSession({
      transcript: 'machine',
      t1Transcript: 'live',
      t2Transcript: 'machine',
      activeTranscriptTier: 't2',
      clips: [clip],
    });
  const noteFrom = (text: string) => ({
    id: 'note-1',
    sessionId: 'sess-1',
    patientId: 'pat-1',
    format: 'soap' as const,
    templateId: 'tpl-1',
    sections: [{ key: 'subjective', label: 'Subjective', body: 'x' }],
    finalized: false,
    generatedFromTranscript: text,
    createdAt: 1,
    updatedAt: 1,
  });

  function finalizeWith(transcript: string, snapshot: string) {
    const note = noteFrom(snapshot);
    const params = makeParams({ session: session(), note, transcript });
    const { result } = renderHook(() => useGeneratePhase(params));
    act(() => result.current.finalize());
    return {
      patch: vi.mocked(params.patchSession).mock.calls[0][0],
      note: { ...note, ...finalizeNote.mock.calls[0][1] },
    };
  }

  it('keeps only the machine text when there are no edits', () => {
    const { patch, note } = finalizeWith('machine', 'machine');
    expect(patch).toMatchObject({ transcript: 'machine', activeTranscriptTier: 't2' });
    expect(JSON.stringify(patch).match(/machine|live/g)).toEqual(['machine']);
    expect(note.generatedFromTranscript).toBeUndefined();
    expect(noteMatchesInputs(note, { transcript: 'machine', templateId: 'tpl-1' })).toBe(true);
    expect(noteMatchesInputs(note, { transcript: 'changed', templateId: 'tpl-1' })).toBe(false);
  });

  it('keeps the edit overlay when there are edits', () => {
    const { patch } = finalizeWith('edited', 'edited');
    expect(patch).toMatchObject({ transcript: 'edited', activeTranscriptTier: 'edited' });
    expect(patch.editedTranscript).toBeUndefined();
  });

  it('keeps the snapshot text when the note is stale', () => {
    const { note } = finalizeWith('machine', 'older');
    expect(note.generatedFromTranscript).toBe('older');
    expect(note).not.toHaveProperty('generatedFromTranscriptHash');
  });

  it('restores the snapshot and a revertible copy on re-open', () => {
    const { patch, note } = finalizeWith('machine', 'machine');
    const params = makeParams({ session: { ...session(), ...patch }, note });
    const { result } = renderHook(() => useGeneratePhase(params));
    act(() => result.current.unfinalize());
    expect(params.patchSession).toHaveBeenCalledWith(
      expect.objectContaining({ t2Transcript: 'machine', status: 'ready' }),
    );
    expect(unfinalizeNote).toHaveBeenCalledWith('note-1', {
      generatedFromTranscript: 'machine',
      generatedFromTranscriptHash: undefined,
    });
  });

  it('regenerate writes fresh text and clears the hash', async () => {
    const { note } = finalizeWith('machine', 'machine');
    const params = makeParams({ note, transcript: 'new text' });
    const { result } = renderHook(() => useGeneratePhase(params));
    await act(async () => {
      await result.current.run('replace');
    });
    const written = updateNote.mock.calls[0][1];
    expect(written.generatedFromTranscript).toBe('new text');
    expect(written).toHaveProperty('generatedFromTranscriptHash', undefined);
  });
});
