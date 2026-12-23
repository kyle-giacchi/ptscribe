import type { PIISpan } from '../src/lib/pii/scrubSpans';

/** One transcript in pii-cases.json. Labels are copied from its text exactly. */
export interface PiiCase {
  id: string;
  text: string;
  /** Identifiers that must be redacted completely. */
  pii: string[];
  /** Neither needed nor harmful to redact, such as a weekday or "Dr". */
  ok: string[];
}

export interface PiiScore {
  /** Identifiers with any part still readable somewhere in the text. */
  left: string[];
  /** Text that was redacted but identifies nobody: the clinical detail a note would lose. */
  extra: string[];
}

const WORDS = /[\p{L}\p{N}]+/gu;

/** Every place a label stands as whole words. */
export function occurrences(text: string, label: string): { start: number; end: number }[] {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const whole = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'gu');
  return [...text.matchAll(whole)].map((m) => ({ start: m.index, end: m.index + label.length }));
}

export function scorePii({ text, pii, ok }: PiiCase, spans: PIISpan[]): PiiScore {
  const words = [...text.matchAll(WORDS)].map((m) => ({
    word: m[0],
    start: m.index,
    end: m.index + m[0].length,
  }));
  const inside = (w: { start: number; end: number }, areas: { start: number; end: number }[]) =>
    areas.some((a) => a.start <= w.start && w.end <= a.end);

  const labelled = [...pii, ...ok].flatMap((label) => occurrences(text, label));
  const left = pii.filter((label) =>
    occurrences(text, label).some((at) => words.some((w) => inside(w, [at]) && !inside(w, spans))),
  );
  const extra: string[] = [];
  let joined = false;
  for (const w of words) {
    const wrong = inside(w, spans) && !inside(w, labelled);
    if (wrong && joined) extra[extra.length - 1] += ` ${w.word}`;
    else if (wrong) extra.push(w.word);
    joined = wrong;
  }
  return { left, extra };
}
