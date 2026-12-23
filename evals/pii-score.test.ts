import cases from './pii-cases.json';
import { occurrences, scorePii, type PiiCase } from './pii-score';

const text = 'Dr. Ann Lee saw Ann. Hawkins Kennedy is negative.';
const redact = (...parts: string[]) =>
  parts.flatMap((p) => occurrences(text, p).map((at) => ({ entity_group: 'X', ...at })));

describe('PII scoring', () => {
  const labels: PiiCase = { id: 'x', text, pii: ['Ann Lee', 'Ann'], ok: ['Dr'] };

  it('counts a partly redacted identifier as left', () => {
    expect(scorePii(labels, redact('Ann'))).toEqual({ left: ['Ann Lee'], extra: [] });
    expect(scorePii(labels, redact('Ann Lee', 'Ann'))).toEqual({ left: [], extra: [] });
  });

  it('reports redacted clinical text, but not text marked ok', () => {
    const spans = redact('Dr', 'Ann Lee', 'Ann', 'Hawkins Kennedy');
    expect(scorePii(labels, spans)).toEqual({ left: [], extra: ['Hawkins Kennedy'] });
  });

  it.each(cases as PiiCase[])('$id: every label is in its own text', ({ text, pii, ok }) => {
    expect([...pii, ...ok].filter((label) => !occurrences(text, label).length)).toEqual([]);
  });
});
