import { describe, expect, it } from 'vitest';
import { chunkText, tokensToSpans } from './nerSpans';

const found = (text: string, tokens: [string, string][]) =>
  tokensToSpans(
    text,
    tokens.map(([word, entity]) => ({ word, entity })),
  ).map((s) => `${s.entity_group}:${text.slice(s.start, s.end)}`);

describe('tokensToSpans', () => {
  it('locates multi-token entities and the right occurrence of a repeated word', () => {
    expect(
      found('will saw Will Smith.', [
        ['will', 'O'],
        ['saw', 'O'],
        ['Will', 'B-PER'],
        ['Smith', 'I-PER'],
        ['.', 'O'],
      ]),
    ).toEqual(['PER:Will Smith']);
  });

  it('finds capitalised names from an uncased model, and reads BILOU tags', () => {
    expect(
      found('Ask Ann Lee and Bob', [
        ['ask', 'O'],
        ['ann', 'B-PATIENT'],
        ['lee', 'L-PATIENT'],
        ['and', 'O'],
        ['bob', 'U-PATIENT'],
      ]),
    ).toEqual(['PATIENT:Ann Lee', 'PATIENT:Bob']);
  });

  it('redacts the whole word when only part of it is tagged', () => {
    expect(
      found('Ask Giacchi now', [
        ['Ask', 'O'],
        ['G', 'B-PER'],
        ['##iac', 'O'],
        ['##chi', 'B-PER'],
        ['now', 'O'],
      ]),
    ).toEqual(['PER:Giacchi']);
  });

  it('keeps same-tag entities separate when other words sit between them', () => {
    expect(
      found('Ann met Bob', [
        ['Ann', 'I-PER'],
        ['met', 'O'],
        ['Bob', 'I-PER'],
      ]),
    ).toEqual(['PER:Ann', 'PER:Bob']);
  });

  it('handles BIOES tags, leading spaces and undecodable tokens', () => {
    expect(
      found('Hi José Ruiz 😀 ok', [
        ['Hi', 'O'],
        [' José', 'B-private_person'],
        [' Ruiz', 'E-private_person'],
        ['\uFFFD', 'O'],
        [' ok', 'O'],
      ]),
    ).toEqual(['private_person:José Ruiz']);
  });
});

describe('chunkText', () => {
  it('covers all text, with correct offsets, in chunks that fit', () => {
    const text = 'One two three. Four five!\nSix seven eight nine ten ' + 'x'.repeat(50);
    const chunks = chunkText(text, (c) => c.length <= 20);
    expect(chunks.map((c) => c.text).join('')).toBe(text);
    for (const c of chunks) {
      expect(c.text.length).toBeLessThanOrEqual(20);
      expect(text.startsWith(c.text, c.offset)).toBe(true);
    }
  });

  it('breaks at a sentence rather than inside a name', () => {
    const chunks = chunkText('It hurts. Seen by John Smith today at noon', (c) => c.length < 40);
    expect(chunks[0].text).toBe('It hurts. ');
  });
});
