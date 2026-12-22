import type { Session } from '@/types';

/**
 * Every rule about a Session's Transcript, as pure functions that return the
 * Session patch to write (docs/invariants.md §Machine-tier promotion order).
 * `useTranscript` applies the patches. The one exception is `t1Transcript`, which
 * `useCapturePhase` also saves while recording, so a crash keeps the live text.
 */

type MachineTier = 't1' | 't2' | 't3';
type TierField = `${MachineTier}Transcript`;

/** The audio of one Capture end. Compared by identity: a new capture is a new object. */
export interface CapturedAudio {
  /** All clips, silence removed. */
  blob: Blob;
  /** Text of clips whose audio is gone. It goes before anything transcribed from `blob`. */
  kept: string;
  /** The clips inside `blob`. One deleted since must not leave the device with it. */
  clipIds: string[];
}

/** Which audio is newest, and which audio each whole-visit tier last transcribed. */
export interface Coverage {
  current: CapturedAudio | null;
  t2?: CapturedAudio;
  t3?: CapturedAudio;
}

export type TierResult =
  /** `freeze` is the live-only join, which can differ from the compiled `text`. */
  | { tier: 't1'; text: string; freeze: string }
  | { tier: 't2' | 't3'; text: string; audio: CapturedAudio };

/** Every transcript field, blank. */
export const NO_TRANSCRIPT = {
  transcript: undefined,
  t1Transcript: undefined,
  t2Transcript: undefined,
  t3Transcript: undefined,
  editedTranscript: undefined,
  activeTranscriptTier: undefined,
} satisfies Partial<Session>;

/**
 * The patch that makes `result` the Transcript, or `null` when it must be dropped.
 *
 * @param typed Edits made since this capture began. A local result goes under
 *              them; older edits are replaced, and so are all edits by T3,
 *              which the clinician asked for.
 */
export function landTier(
  session: Session,
  result: TierResult,
  coverage: Coverage,
  typed = '',
): Partial<Session> | null {
  // A pass that lands after Finalize must not change the signed text. New audio and
  // Improve on a finalized session both move the status on before they land.
  if (session.status === 'finalized') return null;
  const thaw = thawIfFinalized(session);
  const frozen = { ...session, ...thaw };
  const has = (tier: MachineTier) => !!frozen[`${tier}Transcript`]?.trim();

  // Cloud beats local beats live, but only for the same audio: a result for
  // newer audio replaces a higher tier that never heard it.
  const outranked =
    result.tier === 't1'
      ? has('t2') || has('t3')
      : result.tier === 't2'
        ? has('t3') && coverage.t3 === result.audio
        : result.audio !== coverage.current && coverage.t2 === coverage.current;
  if (outranked) return null;

  const text =
    result.tier !== 't1' && result.audio.kept
      ? `${result.audio.kept}\n\n${result.text}`
      : result.text;
  const freeze = result.tier === 't1' ? result.freeze : text;
  const edits = result.tier !== 't3' && typed.trim() ? typed : undefined;
  return {
    ...thaw,
    ...(result.tier === 't2' && has('t3') ? { t3Transcript: undefined } : {}),
    ...(freeze ? { [`${result.tier}Transcript` satisfies TierField]: freeze } : {}),
    transcript: text,
    editedTranscript: edits,
    activeTranscriptTier: edits ? 'edited' : result.tier,
  };
}

/** "Revert to Draft": the best local tier, never cloud. `null` when there is none. */
export function revertToLocal(session: Session): Partial<Session> | null {
  const thaw = thawIfFinalized(session);
  const frozen = { ...session, ...thaw };
  for (const tier of ['t2', 't1'] as const) {
    const text = frozen[`${tier}Transcript`];
    if (text?.trim()) {
      return {
        ...thaw,
        transcript: text,
        editedTranscript: undefined,
        activeTranscriptTier: tier,
      };
    }
  }
  return null;
}

/** The clinician's text over the machine baseline. Blank removes the overlay. */
export function setEdits(text: string): Partial<Session> {
  return text.trim()
    ? { editedTranscript: text, activeTranscriptTier: 'edited' }
    : { editedTranscript: undefined };
}

/**
 * Finalize keeps `transcript` (the effective text) and drops every other copy:
 * all clinical data shares one localStorage budget (CONTEXT.md §Note staleness).
 */
export function compactSession(session: Session, transcript: string): Partial<Session> {
  // Nothing to keep means a clip may hold the only text — leave it all alone.
  if (!transcript.trim()) return {};
  return {
    ...NO_TRANSCRIPT,
    transcript,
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

/**
 * Re-freeze the copy Finalize kept as a machine tier: "Revert" can restore it,
 * and a live-captions pass cannot replace it with only the new clip's text.
 */
export function thawSession(session: Session): Partial<Session> {
  const { transcript, t2Transcript, t3Transcript, activeTranscriptTier } = session;
  if (!transcript?.trim() || t2Transcript || t3Transcript) return {};
  return activeTranscriptTier === 't3'
    ? { t3Transcript: transcript }
    : { t2Transcript: transcript };
}

// `finalizedAt` outlives the status when audio is added without a Re-open.
function thawIfFinalized(session: Session): Partial<Session> {
  return session.finalizedAt === undefined ? {} : thawSession(session);
}
