// Deterministic regex PII detection — the instant first pass that runs the
// moment the Scrub PII modal opens, with no model download.
//
// Scope is intentionally narrow: only structured identifiers that match
// unambiguously. Names, places and dates are left to the optional NER deep
// scan. We deliberately omit DATE and ZIP — in PT notes they collide with
// rep counts, set notation, and goniometry, producing too many false hits.

import type { PIISpan } from './scrubSpans';

type Rule = {
  group: string;
  pattern: RegExp; // must be global; capture group 1 (if present) is the span to redact
};

// Email: standard local@domain.tld, conservative on allowed chars.
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

// US phone: 10 digits, optional +1 / leading 1, optional parenthesised area code.
// Needs a separator after the area code so a bare digit run doesn't match. Later
// separators vary because Whisper writes "415-5550132" and "415, 555-0132".
const PHONE =
  /(?<![\d.])(?:\+?1[\s.-]?)?(?:\(\d{3}\)|\d{3}(?=[\s.,-]))[\s.,-]{0,2}\d{3}[\s.,-]{0,2}\d{4}\b/g;

// SSN: ###-##-#### anywhere; spaced or run together only just after its label,
// because dashless forms collide with other IDs.
const SSN = /\b\d{3}-\d{2}-\d{4}\b/g;
const LABELLED_SSN = /\b(?:SSN|social)\b\D{0,30}(\d{3}[\s-]?\d{2}[\s-]?\d{4})\b/gi;

// Labelled IDs, redacting only the value (capture group 1). The value must hold a
// digit, so "MRN is 552" never redacts the "is". It may be split into short digit
// groups ("447, 1902"), but a value of 5+ characters ends at the first space, so a
// measurement that follows it is kept.
const labelledId = (label: string) =>
  new RegExp(
    `\\b(?:${label})[:\\s#,.?]*(?:(?:it['’]s|it is|is|was)[:\\s,]+)?` +
      `((?=[a-z-]*\\d)[a-z\\d-]{5,}|\\d{1,4}(?:[\\s,-]+\\d{2,4})+|(?=[a-z-]*\\d)[a-z\\d-]+)\\b`,
    'gi',
  );
const MRN = labelledId('MRN|medical record (?:number|no\\b|#)');
const OTHER_ID = labelledId('(?:claim|policy|member|account|insurance) (?:number|no\\b|id|#)');

// Seven or more digits read out as words: a phone, MRN or SSN. Reps are counted
// aloud too, so a run never starts where three words count up or down by one.
// shortcut: an ID that opens with such a run ("one two three…") is missed here.
const DIGITS = 'zero|one|two|three|four|five|six|seven|eight|nine'.split('|');
const counting = [...DIGITS.keys()].slice(0, 8).flatMap((i) => {
  const three = DIGITS.slice(i, i + 3);
  return [three, [...three].reverse()].map((words) => words.join('[\\s,.-]+'));
});
const DIGIT_WORD = `(?:oh|${DIGITS.join('|')})`;
const SPOKEN_NUMBER = new RegExp(
  `\\b(?!(?:${counting.join('|')})\\b)${DIGIT_WORD}(?:[\\s,-]+${DIGIT_WORD}){6,}\\b`,
  'gi',
);

const RULES: Rule[] = [
  { group: 'EMAIL', pattern: EMAIL },
  { group: 'PHONE', pattern: PHONE },
  { group: 'SSN', pattern: SSN },
  { group: 'SSN', pattern: LABELLED_SSN },
  { group: 'MRN', pattern: MRN },
  { group: 'ID', pattern: OTHER_ID },
  { group: 'ID', pattern: SPOKEN_NUMBER },
];

/** Detect structured PII spans via regex. Pure and synchronous. */
export function detectRegexPII(text: string): PIISpan[] {
  const spans: PIISpan[] = [];
  for (const { group, pattern } of RULES) {
    pattern.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = pattern.exec(text)) !== null) {
      // If the rule captured a sub-group, redact just that; else the whole match.
      const hasCapture = m[1] !== undefined;
      const value = hasCapture ? m[1] : m[0];
      const start = hasCapture ? m.index + m[0].lastIndexOf(m[1]) : m.index;
      const end = start + value.length;
      if (value.length > 0) spans.push({ entity_group: group, start, end });
      // Guard against zero-width matches looping forever.
      if (m.index === pattern.lastIndex) pattern.lastIndex++;
    }
  }
  return spans;
}
