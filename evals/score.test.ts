import visits from './visits.json';
import { compare, missing, normalize, scoreVisit, scriptText, werPct, type Visit } from './score';

describe('eval scoring', () => {
  it('treats different spellings of the same thing as equal', () => {
    expect(normalize('Three sets of twelve, 97% on March 14th, four+')).toBe(
      normalize('3 sets of 12; 97 percent on march 14, 4 plus'),
    );
    expect(normalize('forty-five degrees')).toBe('45 degrees');
    expect(normalize('4/5')).toBe('4 out of 5');
    expect(werPct('Pain is 3 out of 10.', 'pain is three out of ten')).toBe(0);
    expect(werPct('no numbness today', 'numbness today')).toBeCloseTo(33.3);
  });

  it('sorts identifiers into left, misheard and removed', () => {
    const visit: Visit = {
      id: 'x',
      room: 'quiet',
      lines: ['T: Hi Marcus, call 415-555-0132 about Fresno. Hawkins Kennedy is negative.', 3],
      facts: ['hawkins kennedy', 'is negative'],
      pii: ['marcus', '415 555 0132', 'fresno'],
    };
    const heard = 'Hi Marcus, call 415, 555-0132 about Frezno. Hawkins Kennedy is negative.';
    const deep = 'Hi [PER], call 415, 555-0132 about Frezno. [PER] is negative.';
    const score = scoreVisit(visit, heard, { quick: heard, deep }, { quick: '', deep: '' });
    expect(score).toMatchObject({
      factsMissed: [],
      factsScrubbed: ['hawkins kennedy'],
      piiLeftQuick: ['marcus', '415 555 0132'],
      piiLeftDeep: ['415 555 0132'],
      piiMisheard: ['fresno'],
      piiLeftOnScript: [],
    });
    expect(compare(score, { ...score, piiLeftDeep: ['marcus'] })).toEqual({
      better: ['piiLeftDeep: 415 555 0132'],
      worse: ['piiLeftDeep: marcus'],
      revealed: [],
    });
    // Now transcribed correctly, and so visibly leaking: not a regression.
    expect(compare(score, { ...score, piiMisheard: [], piiLeftQuick: ['fresno'] })).toMatchObject({
      worse: [],
      revealed: ['piiLeftQuick: fresno'],
    });
  });

  it.each(visits as Visit[])('$id: every label is in its own script', (visit) => {
    expect(missing(scriptText(visit), [...visit.facts, ...visit.pii])).toEqual([]);
  });
});
