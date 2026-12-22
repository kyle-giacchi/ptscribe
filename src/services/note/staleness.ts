import type { ID, Note, SessionModifiers } from '@/types';

/**
 * Staleness tracking for generated notes (CONTEXT.md §Note staleness).
 *
 * A note records the exact inputs it was generated from — the transcript text
 * (`generatedFromTranscript`, or its hash once Finalize compacted it), the
 * `templateId`, and the `modifiers` snapshot.
 * The transcript is never frozen ("locked") in the UI; instead these pure
 * helpers compare the live inputs against the note's snapshot so the app can:
 *   - disable a no-op Regenerate (inputs unchanged), and
 *   - flag a note as stale and gate Finalize when an input has since diverged.
 *
 * Because the snapshot lives on the immutable note, the audit guarantee — a note
 * always reflects the transcript/template/modifiers that produced it — holds
 * without a separate lock state.
 */

/** The live generation inputs to compare against a note's snapshot. */
interface NoteInputs {
  transcript: string;
  templateId?: ID;
  modifiers?: SessionModifiers;
}

type NoteSnapshot = Pick<
  Note,
  'generatedFromTranscript' | 'generatedFromTranscriptHash' | 'templateId' | 'modifiers'
>;

/**
 * cyrb53 plus length: synchronous change detection, not a security hash. The
 * staleness helpers are pure and sync, which rules out `crypto.subtle`.
 */
export function hashTranscript(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${text.length}:${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}`;
}

function transcriptMatches(note: NoteSnapshot, transcript: string): boolean {
  if (note.generatedFromTranscript !== undefined) {
    return transcript === note.generatedFromTranscript;
  }
  if (note.generatedFromTranscriptHash !== undefined) {
    return hashTranscript(transcript) === note.generatedFromTranscriptHash;
  }
  return transcript === '';
}

const EMPTY_MODIFIERS: SessionModifiers = {
  clinicalDetail: [],
  codingBilling: [],
  beyondNote: [],
  customInstructions: [],
};

/**
 * Order-independent canonical string for a modifier set, so that re-selecting
 * the same chips in a different order does not read as a change. Optional scalar
 * fields are normalized to `null` so an absent vs. unset field compares equal.
 */
function canonicalModifiers(m: SessionModifiers | undefined): string {
  const x = m ?? EMPTY_MODIFIERS;
  return JSON.stringify({
    voice: x.voice ?? null,
    length: x.length ?? null,
    language: x.language ?? null,
    clinicalDetail: [...x.clinicalDetail].sort(),
    codingBilling: [...x.codingBilling].sort(),
    beyondNote: [...x.beyondNote].sort(),
    customInstructions: [...x.customInstructions]
      .map((c) => ({ id: c.id, text: c.text, active: c.active }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  });
}

/**
 * True when a note exists and all generation inputs still match the snapshot it
 * was generated from. Returns false when there is no note (nothing to match).
 */
export function noteMatchesInputs(note: NoteSnapshot | undefined, current: NoteInputs): boolean {
  if (!note) return false;
  return (
    transcriptMatches(note, current.transcript) &&
    (current.templateId ?? '') === (note.templateId ?? '') &&
    canonicalModifiers(current.modifiers) === canonicalModifiers(note.modifiers)
  );
}

/**
 * True when a note exists but a generation input has since diverged from its
 * snapshot — the note no longer reflects the current transcript/template/
 * modifiers. False when there is no note.
 */
export function isNoteStale(note: NoteSnapshot | undefined, current: NoteInputs): boolean {
  return !!note && !noteMatchesInputs(note, current);
}
