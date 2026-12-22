import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch } from 'react';
import { useNotes } from '@/contexts/NotesProvider';
import { thawNote } from '@/services/note/compaction';
import {
  landTier,
  revertToLocal as revertToLocalPatch,
  setEdits,
  type CapturedAudio,
  type Coverage,
  type TierResult,
} from '@/services/transcript/transcript';
import type { CaptureEndResult } from '@/services/capture/runCaptureEnd';
import type { SessionMachineAction, SessionMachineState } from './sessionMachine/types';
import type { Note, Session } from '@/types';

/**
 * Write a transcript patch to both copies: the Session and the machine's
 * on-screen document.
 */
export function writeTranscript(
  patch: Partial<Session>,
  patchSession: (patch: Partial<Session>) => void,
  dispatch: Dispatch<SessionMachineAction>,
): void {
  if ('transcript' in patch) {
    dispatch({ type: 'transcript/setBaseline', text: patch.transcript ?? '' });
  }
  if ('editedTranscript' in patch) {
    dispatch({ type: 'transcript/setEdited', text: patch.editedTranscript ?? '' });
  }
  patchSession(patch);
}

interface UseTranscriptParams {
  session: Session | undefined;
  note: Note | undefined;
  /** The on-screen document. */
  document: SessionMachineState['transcript'];
  patchSession: (patch: Partial<Session>) => void;
  dispatch: Dispatch<SessionMachineAction>;
}

export interface TranscriptOwner {
  /** Audio of the last Capture end. `null` until one runs, so also after a reload. */
  audio: CapturedAudio | null;
  /** A recording or upload is starting: edits made before now will be replaced. */
  beginCapture: () => void;
  /** Take a Capture-end result: its audio starts T2, its live text lands as T1. */
  captured: (result: CaptureEndResult) => void;
  /**
   * Report a finished machine pass. `extra` is saved in the same write, even
   * when the text is dropped. Returns whether the text became the Transcript.
   */
  land: (result: TierResult, extra?: Partial<Session>) => boolean;
  /** Returns false when there is no local tier to go back to. */
  revertToLocal: () => boolean;
  /** On screen only, until `commitEdits`. */
  edit: (text: string) => void;
  commitEdits: () => void;
  /** Edit and save at once. Blank removes the edits. */
  replaceEdits: (text: string) => void;
  /** Session reset: forget the audio. */
  reset: () => void;
}

/** The only writer of a Session's Transcript. The rules are in services/transcript/transcript.ts. */
export function useTranscript({
  session,
  note,
  document,
  patchSession,
  dispatch,
}: UseTranscriptParams): TranscriptOwner {
  const { updateNote } = useNotes();
  const [audio, setAudio] = useState<CapturedAudio | null>(null);
  const coverageRef = useRef<Coverage>({ current: null });
  // Edits made since the last capture began, current before React commits them.
  const typedRef = useRef<string | null>(null);

  // Passes finish long after they start, so they read the latest entities.
  const latestRef = useRef({ session, note, document });
  useEffect(() => {
    latestRef.current = { session, note, document };
    if (!document.edited) typedRef.current = null;
  }, [session, note, document]);

  const write = useCallback(
    (patch: Partial<Session>) => writeTranscript(patch, patchSession, dispatch),
    [patchSession, dispatch],
  );

  // The note's hash can be turned back into its snapshot only while the text it
  // was made from is still there.
  const thawNoteFirst = useCallback(() => {
    const { session: s, note: n } = latestRef.current;
    if (n?.generatedFromTranscriptHash) updateNote(n.id, thawNote(n, s?.transcript));
  }, [updateNote]);

  const land = useCallback(
    (result: TierResult, extra: Partial<Session> = {}): boolean => {
      const { session: s } = latestRef.current;
      const patch = s ? landTier(s, result, coverageRef.current, typedRef.current ?? '') : null;
      if (patch) {
        thawNoteFirst();
        if (result.tier !== 't1') coverageRef.current[result.tier] = result.audio;
        write({ ...patch, ...extra });
      } else if (Object.keys(extra).length > 0) {
        patchSession(extra);
      }
      return patch !== null;
    },
    [write, patchSession, thawNoteFirst],
  );

  const captured = useCallback(
    (result: CaptureEndResult) => {
      const s = latestRef.current.session;
      if (result.silenced) {
        // Audio already purged can't be transcribed again: its text must outlive T2/T3.
        // The first capture wins, so a further take in this visit isn't doubled.
        // shortcut: after a reload, text of a still-loadable clip can repeat; split text per clip if it matters.
        const kept =
          result.droppedClips === 0
            ? ''
            : coverageRef.current.current?.kept ||
              s?.editedTranscript?.trim() ||
              s?.transcript?.trim() ||
              '';
        const next = { blob: result.silenced, kept, clipIds: result.clipIds };
        coverageRef.current.current = next;
        setAudio(next);
      }
      if (result.baseline) land({ tier: 't1', text: result.baseline, freeze: result.t1 });
    },
    [land],
  );

  const revertToLocal = useCallback(() => {
    const s = latestRef.current.session;
    const patch = s ? revertToLocalPatch(s) : null;
    if (!patch) return false;
    thawNoteFirst();
    write(patch);
    return true;
  }, [write, thawNoteFirst]);

  const edit = useCallback(
    (text: string) => {
      typedRef.current = text;
      dispatch({ type: 'transcript/setEdited', text });
    },
    [dispatch],
  );

  const commitEdits = useCallback(() => {
    const { session: s, document: doc } = latestRef.current;
    const text = typedRef.current ?? doc.edited;
    // Session only: the screen already shows this text, or something newer.
    if (text.trim() || s?.editedTranscript) patchSession(setEdits(text));
  }, [patchSession]);

  const replaceEdits = useCallback(
    (text: string) => {
      typedRef.current = text;
      write(setEdits(text));
    },
    [write],
  );

  const beginCapture = useCallback(() => {
    typedRef.current = null;
  }, []);

  const reset = useCallback(() => {
    coverageRef.current = { current: null };
    setAudio(null);
  }, []);

  return useMemo(
    () => ({
      audio,
      beginCapture,
      captured,
      land,
      revertToLocal,
      edit,
      commitEdits,
      replaceEdits,
      reset,
    }),
    [audio, beginCapture, captured, land, revertToLocal, edit, commitEdits, replaceEdits, reset],
  );
}
