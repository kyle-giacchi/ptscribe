// Turns token-classification output into character spans. transformers.js returns
// no character offsets, so tokens are located in the source text in order.
import type { PIISpan } from './scrubSpans';

/** One token from the pipeline, run with `ignore_labels: []` so none are missing. */
export type NerToken = { entity: string; word: string };

// Uncased models return lowercase tokens. ASCII only, so offsets keep matching the text.
const lower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

const WORD = /[\p{L}\p{M}\p{N}]/u;

export function tokensToSpans(text: string, tokens: NerToken[]): PIISpan[] {
  const spans: PIISpan[] = [];
  const haystack = lower(text);
  let cursor = 0;
  let previousTag = '';

  for (const { entity, word } of tokens) {
    const piece = word.replace(/^##/, '').trim(); // BERT marks word continuations with ##
    const at = piece ? haystack.indexOf(lower(piece), cursor) : -1;
    if (at === -1) continue;
    cursor = at + piece.length;

    const [, prefix, tag] = /^(?:([BIESLU])-)?(.*)$/.exec(entity)!;
    if (tag === 'O') {
      previousTag = '';
      continue;
    }

    // Models can tag only part of a word; redact all of it.
    let start = at;
    let end = cursor;
    while (start > 0 && WORD.test(text[start - 1]) && WORD.test(text[start])) start--;
    while (end < text.length && WORD.test(text[end]) && WORD.test(text[end - 1])) end++;

    const last = spans.at(-1);
    const continues = previousTag === tag && !['B', 'S', 'U'].includes(prefix);
    if (last && (start < last.end || continues)) last.end = Math.max(last.end, end);
    else spans.push({ entity_group: tag, start, end });
    previousTag = tag;
  }
  return spans;
}

/**
 * Split text until every chunk `fits` the model, which otherwise silently ignores
 * whatever is past its token limit. Prefers line, then sentence, then word breaks.
 */
export function chunkText(
  text: string,
  fits: (chunk: string) => boolean,
  offset = 0,
): { text: string; offset: number }[] {
  if (text.length < 2 || fits(text)) return [{ text, offset }];
  const half = text.slice(0, Math.ceil(text.length / 2));
  const breakAt = [/\n(?!.*\n)/s, /[.?!]\s(?!.*[.?!]\s)/s, /\s(?!.*\s)/s]
    .map((re) => re.exec(half))
    .find((m) => m !== null);
  const cut = breakAt ? breakAt.index + breakAt[0].length : half.length;
  return [
    ...chunkText(text.slice(0, cut), fits, offset),
    ...chunkText(text.slice(cut), fits, offset + cut),
  ];
}
