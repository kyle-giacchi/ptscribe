import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useReducer, useState } from 'react';
import { hashTranscript } from '@/services/note/staleness';
import type { CaptureEndResult } from '@/services/capture/runCaptureEnd';
import type { Note, Session } from '@/types';
import { sessionMachineReducer } from './sessionMachine/reducer';
import { createInitialSessionMachineState } from './sessionMachine/types';

const updateNote = vi.hoisted(() => vi.fn());
vi.mock('@/contexts/NotesProvider', () => ({ useNotes: () => ({ updateNote }) }));

import { useTranscript } from './useTranscript';

/** The real reducer and a stateful Session, so both copies can be compared. */
function setup(initial: Partial<Session> = {}, note?: Partial<Note>) {
  return renderHook(() => {
    const [session, setSession] = useState({
      id: 's1',
      status: 'draft',
      clips: [],
      ...initial,
    } as unknown as Session);
    const [state, dispatch] = useReducer(sessionMachineReducer, undefined, () =>
      createInitialSessionMachineState({
        baseline: initial.transcript ?? '',
        edited: initial.editedTranscript ?? '',
      }),
    );
    const [patchSession] = useState(
      () => (patch: Partial<Session>) => setSession((s) => ({ ...s, ...patch })),
    );
    const owner = useTranscript({
      session,
      note: note as Note | undefined,
      document: state.transcript,
      patchSession,
      dispatch,
    });
    return { owner, session, screen: state.transcript, patchSession };
  }).result;
}

const captureEnd = (over: Partial<CaptureEndResult> = {}): CaptureEndResult => ({
  silenced: new Blob(['x']),
  clipIds: ['c1'],
  droppedClips: 0,
  trimFailures: 0,
  baseline: '',
  t1: '',
  ...over,
});

type Hook = ReturnType<typeof setup>;
const capture = (r: Hook, over?: Partial<CaptureEndResult>) =>
  act(() => r.current.owner.captured(captureEnd(over)));
const land = (r: Hook, tier: 't2' | 't3', text: string, audio = r.current.owner.audio!) =>
  act(() => void r.current.owner.land({ tier, text, audio }));

beforeEach(() => vi.clearAllMocks());

describe('useTranscript', () => {
  it('audio added after a cloud pass replaces the cloud text, on screen and saved', () => {
    const r = setup();
    capture(r);
    land(r, 't2', 'local one');
    land(r, 't3', 'cloud one');
    capture(r, { baseline: 'live one two', t1: 'live one two' });
    expect(r.current.screen.baseline).toBe('cloud one');

    land(r, 't2', 'local one two');

    expect(r.current.screen.baseline).toBe('local one two');
    expect(r.current.session).toMatchObject({
      transcript: 'local one two',
      activeTranscriptTier: 't2',
      t3Transcript: undefined,
    });
  });

  it('old edits go when new text lands; edits typed after the capture stay on top', () => {
    const r = setup({ transcript: 'one', editedTranscript: 'edited one' });
    act(() => r.current.owner.beginCapture());
    capture(r);
    land(r, 't2', 'one two');
    expect(r.current.screen).toEqual({ baseline: 'one two', edited: '' });

    capture(r);
    act(() => r.current.owner.edit('typed meanwhile'));
    land(r, 't2', 'one two three');
    expect(r.current.screen).toEqual({ baseline: 'one two three', edited: 'typed meanwhile' });
    expect(r.current.session).toMatchObject({
      transcript: 'one two three',
      editedTranscript: 'typed meanwhile',
    });
  });

  it('keeps existing text only when some audio could not be loaded', () => {
    const r = setup({ transcript: 'signed visit' });
    capture(r, { droppedClips: 1 });
    expect(r.current.owner.audio?.kept).toBe('signed visit');
    land(r, 't2', 'new clip');
    expect(r.current.session.transcript).toBe('signed visit\n\nnew clip');

    capture(r, { droppedClips: 1 });
    expect(r.current.owner.audio?.kept).toBe('signed visit');
    capture(r);
    expect(r.current.owner.audio?.kept).toBe('');
  });

  it('drops a pass that lands after Finalize', () => {
    const r = setup({ transcript: 'signed' });
    capture(r);
    act(() => r.current.patchSession({ status: 'finalized', finalizedAt: 1 }));
    land(r, 't2', 'late');
    expect(r.current.screen.baseline).toBe('signed');
    expect(r.current.session.transcript).toBe('signed');
  });

  it("restores the note's snapshot before replacing the signed text it was hashed from", () => {
    const r = setup(
      { transcript: 'signed', finalizedAt: 1 },
      { id: 'n1', generatedFromTranscriptHash: hashTranscript('signed') },
    );
    capture(r);
    land(r, 't2', 'signed and more');
    expect(updateNote).toHaveBeenCalledWith('n1', {
      generatedFromTranscript: 'signed',
      generatedFromTranscriptHash: undefined,
    });
  });

  it('saves the extra fields even when the text is dropped', () => {
    const r = setup();
    capture(r);
    const old = r.current.owner.audio!;
    capture(r);
    land(r, 't2', 'newer');
    let landed = true;
    act(() => {
      landed = r.current.owner.land(
        { tier: 't3', text: 'cloud', audio: old },
        { cloudTranscribeCount: 1 },
      );
    });
    expect(landed).toBe(false);
    expect(r.current.session).toMatchObject({ transcript: 'newer', cloudTranscribeCount: 1 });
  });

  it('commit saves the typed text; reverting removes it from both copies', () => {
    const r = setup({ transcript: 'machine' });
    act(() => r.current.owner.edit('mine'));
    expect(r.current.session.editedTranscript).toBeUndefined();
    act(() => r.current.owner.commitEdits());
    expect(r.current.session.editedTranscript).toBe('mine');
    act(() => r.current.owner.replaceEdits(''));
    expect(r.current.session.editedTranscript).toBeUndefined();
    expect(r.current.screen.edited).toBe('');
  });
});
