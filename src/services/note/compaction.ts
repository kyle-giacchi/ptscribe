import { hashTranscript } from './staleness';
import type { Note, Session } from '@/types';

/**
 * Finalize compaction (CONTEXT.md §Note staleness): all clinical data shares one
 * localStorage budget, so a finalized visit keeps a single copy of its
 * transcript. `compact*` runs at Finalize; `thaw*` runs before anything can
 * rewrite the transcript again, so that one copy stays recoverable.
 */

/** Keep `transcript` (the effective text) and drop every other copy. */
export function compactSession(session: Session, transcript: string): Partial<Session> {
  // Nothing to keep means a clip may hold the only text — leave it all alone.
  if (!transcript.trim()) return {};
  return {
    transcript,
    t1Transcript: undefined,
    t2Transcript: undefined,
    t3Transcript: undefined,
    editedTranscript: undefined,
    activeTranscriptTier:
      transcript === (session.transcript ?? '') ? session.activeTranscriptTier : 'edited',
    clips: session.clips.map((c) => ({
      ...c,
      transcript: undefined,
      t1Transcript: undefined,
      t2Transcript: undefined,
      t3Transcript: undefined,
    })),
  };
}

/** Swap the snapshot for its hash, unless it differs from the text being kept. */
export function compactNote(note: Note, transcript: string): Partial<Note> {
  if (!transcript.trim() || note.generatedFromTranscript !== transcript) return {};
  return {
    generatedFromTranscript: undefined,
    generatedFromTranscriptHash: hashTranscript(transcript),
  };
}

/**
 * Re-freeze the kept copy as a machine tier: "Revert" can restore it, and a
 * live-captions capture-end pass cannot replace it with only the new clip's text.
 */
export function thawSession(session: Session): Partial<Session> {
  const { transcript, t2Transcript, t3Transcript, activeTranscriptTier } = session;
  if (!transcript?.trim() || t2Transcript || t3Transcript) return {};
  return activeTranscriptTier === 't3'
    ? { t3Transcript: transcript }
    : { t2Transcript: transcript };
}

/** Restore the snapshot text while the kept copy still matches its hash. */
export function thawNote(note: Note, transcript: string | undefined): Partial<Note> {
  const hash = note.generatedFromTranscriptHash;
  if (!hash || transcript === undefined || hashTranscript(transcript) !== hash) return {};
  return { generatedFromTranscript: transcript, generatedFromTranscriptHash: undefined };
}
