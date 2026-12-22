import { hashTranscript } from './staleness';
import type { Note } from '@/types';

/**
 * The Note's half of Finalize compaction (CONTEXT.md §Note staleness). The
 * Session's half is in services/transcript/transcript.ts.
 */

/** Swap the snapshot for its hash, unless it differs from the text being kept. */
export function compactNote(note: Note, transcript: string): Partial<Note> {
  if (!transcript.trim() || note.generatedFromTranscript !== transcript) return {};
  return {
    generatedFromTranscript: undefined,
    generatedFromTranscriptHash: hashTranscript(transcript),
  };
}

/** Restore the snapshot text while the kept copy still matches its hash. */
export function thawNote(note: Note, transcript: string | undefined): Partial<Note> {
  const hash = note.generatedFromTranscriptHash;
  if (!hash || transcript === undefined || hashTranscript(transcript) !== hash) return {};
  return { generatedFromTranscript: transcript, generatedFromTranscriptHash: undefined };
}
