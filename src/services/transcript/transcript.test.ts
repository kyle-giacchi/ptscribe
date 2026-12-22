import { describe, it, expect } from 'vitest';
import type { Session } from '@/types';
import {
  compactSession,
  landTier,
  revertToLocal,
  setEdits,
  thawSession,
  type CapturedAudio,
  type Coverage,
} from './transcript';

const make = (over: Partial<Session> = {}) =>
  ({ id: 's1', status: 'draft', clips: [], ...over }) as unknown as Session;
const capture = (kept = ''): CapturedAudio => ({ blob: new Blob(['a']), kept, clipIds: [] });
const first = capture();
const second = capture();
const on = (current: CapturedAudio, over: Partial<Coverage> = {}): Coverage => ({
  current,
  ...over,
});
const t1 = { tier: 't1', text: 'compiled', freeze: 'live' } as const;

describe('landTier — same audio', () => {
  it('writes the baseline, freezes the tier and clears older edits', () => {
    expect(
      landTier(
        make({ editedTranscript: 'old edit' }),
        { tier: 't2', text: 'hello', audio: first },
        on(first),
      ),
    ).toEqual({
      transcript: 'hello',
      activeTranscriptTier: 't2',
      editedTranscript: undefined,
      t2Transcript: 'hello',
    });
  });

  it('drops a T2 result that lands after T3 heard the same audio', () => {
    expect(
      landTier(
        make({ t3Transcript: 'cloud' }),
        { tier: 't2', text: 'local', audio: first },
        on(first, { t3: first }),
      ),
    ).toBeNull();
  });

  it('lets T3 replace T2, keeping t2 for Revert', () => {
    const patch = landTier(
      make({ t2Transcript: 'local' }),
      { tier: 't3', text: 'cloud', audio: first },
      on(first, { t2: first }),
    );
    expect(patch).toMatchObject({ transcript: 'cloud', t3Transcript: 'cloud' });
    expect(patch).not.toHaveProperty('t2Transcript');
  });

  it('T1 freezes the live-only join, omits a blank one, and never beats T2 or T3', () => {
    expect(landTier(make(), t1, on(first))).toMatchObject({
      transcript: 'compiled',
      t1Transcript: 'live',
    });
    expect(landTier(make(), { ...t1, freeze: '' }, on(first))).not.toHaveProperty('t1Transcript');
    expect(landTier(make({ t2Transcript: 'local' }), t1, on(first))).toBeNull();
    expect(landTier(make({ t3Transcript: 'cloud' }), t1, on(first))).toBeNull();
    expect(landTier(make({ t2Transcript: '  ' }), t1, on(first))).not.toBeNull();
  });
});

describe('landTier — newer audio', () => {
  it('T2 over a new recording replaces a T3 that never heard it', () => {
    expect(
      landTier(
        make({ t3Transcript: 'cloud', transcript: 'cloud', activeTranscriptTier: 't3' }),
        { tier: 't2', text: 'everything', audio: second },
        on(second, { t3: first }),
      ),
    ).toMatchObject({
      transcript: 'everything',
      activeTranscriptTier: 't2',
      t2Transcript: 'everything',
      t3Transcript: undefined,
    });
  });

  it('does the same after a reload, when T3 coverage is unknown', () => {
    expect(
      landTier(
        make({ t3Transcript: 'cloud' }),
        { tier: 't2', text: 'everything', audio: second },
        on(second),
      ),
    ).toMatchObject({ transcript: 'everything' });
  });

  it('drops a T3 result for old audio once T2 has covered the new audio', () => {
    const late = { tier: 't3', text: 'cloud', audio: first } as const;
    expect(landTier(make(), late, on(second, { t2: second }))).toBeNull();
    expect(landTier(make(), late, on(second, { t2: first }))).not.toBeNull();
  });

  it('puts text whose audio is gone before the new text', () => {
    expect(
      landTier(
        make(),
        { tier: 't2', text: 'new clip', audio: capture('signed visit') },
        on(second),
      ),
    ).toMatchObject({ t2Transcript: 'signed visit\n\nnew clip' });
  });
});

describe('landTier — edits typed since the capture', () => {
  it('T2 lands under them; T3 replaces them', () => {
    expect(
      landTier(make(), { tier: 't2', text: 'machine', audio: first }, on(first), 'typed'),
    ).toMatchObject({
      transcript: 'machine',
      t2Transcript: 'machine',
      editedTranscript: 'typed',
      activeTranscriptTier: 'edited',
    });
    expect(
      landTier(make(), { tier: 't3', text: 'cloud', audio: first }, on(first), 'typed'),
    ).toMatchObject({ editedTranscript: undefined, activeTranscriptTier: 't3' });
  });
});

describe('Finalize and after', () => {
  const signed = make({ status: 'finalized', finalizedAt: 1, transcript: 'signed' });

  it('nothing lands on a finalized session', () => {
    expect(landTier(signed, { tier: 't2', text: 'late', audio: first }, on(first))).toBeNull();
    expect(landTier(signed, t1, on(first))).toBeNull();
  });

  it('protects the kept copy when audio is added without a Re-open', () => {
    const reopened = make({ ...signed, status: 'draft' });
    expect(landTier(reopened, t1, on(first))).toBeNull();
    expect(
      landTier(reopened, { tier: 't3', text: 'cloud', audio: first }, on(first)),
    ).toMatchObject({ t2Transcript: 'signed', transcript: 'cloud' });
    expect(revertToLocal(make({ ...reopened, t1Transcript: 'new clip only' }))).toMatchObject({
      transcript: 'signed',
    });
  });

  it('compact keeps one copy and thaw re-freezes it in the tier it came from', () => {
    const cloud = make({ transcript: 'x', t3Transcript: 'x', activeTranscriptTier: 't3' });
    const compacted = make({ ...cloud, ...compactSession(cloud, 'x') });
    expect(compacted).toMatchObject({ transcript: 'x', t3Transcript: undefined });
    expect(thawSession(compacted)).toEqual({ t3Transcript: 'x' });
    expect(compactSession(cloud, ' ')).toEqual({});
  });
});

describe('revertToLocal / setEdits', () => {
  it('prefers t2, falls back to t1, never cloud', () => {
    expect(revertToLocal(make({ t1Transcript: 'live', t2Transcript: 'local' }))).toMatchObject({
      transcript: 'local',
      activeTranscriptTier: 't2',
      editedTranscript: undefined,
    });
    expect(revertToLocal(make({ t1Transcript: 'live' }))).toMatchObject({ transcript: 'live' });
    expect(revertToLocal(make({ t2Transcript: ' ', t3Transcript: 'cloud' }))).toBeNull();
  });

  it('a blank edit removes the overlay', () => {
    expect(setEdits('fixed')).toEqual({
      editedTranscript: 'fixed',
      activeTranscriptTier: 'edited',
    });
    expect(setEdits(' ')).toEqual({ editedTranscript: undefined });
  });
});

describe('landTier — Improve on a finalized session', () => {
  it('lands once the running call has moved the status on, keeping the signed text for Revert', () => {
    const signed = {
      finalizedAt: 1,
      transcript: 'signed',
      activeTranscriptTier: 'edited',
    } as const;
    const cloud = { tier: 't3', text: 'cloud', audio: first } as const;
    expect(landTier(make({ ...signed, status: 'finalized' }), cloud, on(first))).toBeNull();
    expect(landTier(make({ ...signed, status: 'transcribing' }), cloud, on(first))).toMatchObject({
      transcript: 'cloud',
      t2Transcript: 'signed',
      t3Transcript: 'cloud',
    });
  });
});
