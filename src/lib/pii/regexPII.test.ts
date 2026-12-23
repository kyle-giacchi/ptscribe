import { describe, it, expect } from 'vitest';
import { detectRegexPII } from './regexPII';
import { applySpans } from './scrubSpans';

/** Convenience: detect + redact in one step for assertions. */
function scrub(text: string): string {
  return applySpans(text, detectRegexPII(text)).scrubbed;
}

describe('detectRegexPII', () => {
  describe('EMAIL', () => {
    it('matches a standard address', () => {
      expect(scrub('Reach me at jane.doe@clinic.org tomorrow')).toBe(
        'Reach me at [EMAIL] tomorrow',
      );
    });
    it('matches plus-addressing and subdomains', () => {
      expect(scrub('a+b@mail.sub.example.co.uk')).toBe('[EMAIL]');
    });
  });

  describe('PHONE', () => {
    it('matches dashed US number', () => {
      expect(scrub('call 415-555-0132 please')).toBe('call [PHONE] please');
    });
    it('matches parenthesised area code', () => {
      expect(scrub('(415) 555-0132')).toBe('[PHONE]');
    });
    it('matches +1 prefix', () => {
      expect(scrub('+1 415 555 0132')).toBe('[PHONE]');
    });
    it('does NOT match rep/set notation', () => {
      expect(scrub('3 sets of 10 reps, 120 degrees')).toBe('3 sets of 10 reps, 120 degrees');
    });
    it('does NOT match goniometry like 120/0', () => {
      expect(scrub('ROM 120/0 with pain')).toBe('ROM 120/0 with pain');
    });
  });

  describe('SSN', () => {
    it('matches dashed SSN', () => {
      expect(scrub('SSN 123-45-6789')).toBe('SSN [SSN]');
    });
    it('does NOT match a 9-digit run without dashes', () => {
      expect(scrub('123456789')).toBe('123456789');
    });
  });

  describe('MRN', () => {
    it('redacts only the value, keeping the label', () => {
      expect(scrub('MRN: A12345')).toBe('MRN: [MRN]');
    });
    it('matches "medical record number"', () => {
      expect(scrub('medical record number 99887')).toBe('medical record number [MRN]');
    });
  });

  describe('numbers as Whisper writes them', () => {
    it.each([
      ["It's 415-5550132.", "It's [PHONE]."],
      ['call 415, 555-0132', 'call [PHONE]'],
      ['My medical record number is 4471902.', 'My medical record number is [MRN].'],
      ['medical record number is 447, 1902. And', 'medical record number is [MRN]. And'],
      ["Medical record number? It's 4471902", "Medical record number? It's [MRN]"],
      ['member ID XEH90417. Yes', 'member ID [ID]. Yes'],
      ['policy number is 88 041 7726', 'policy number is [ID]'],
      ['claim number is WC-2209417 and', 'claim number is [ID] and'],
      ['Social is 987 65 4321.', 'Social is [SSN].'],
      ['four one five, five five five, oh one four seven', '[ID]'],
    ])('%s', (text, expected) => expect(scrub(text)).toBe(expected));

    it.each([
      'one, two, three, four, five, six, seven, eight, nine',
      'ten, nine, eight, seven, six, five, four, three, two, one',
      'The MRN is on the form',
      'insurance number of visits is 12',
      'Codes 97110, 97140 and 97530',
      'Flexion 0 to 125 degrees, blood pressure 128 over 76, 1240 feet',
    ])('leaves alone: %s', (text) => expect(scrub(text)).toBe(text));

    it('keeps a measurement that follows an ID', () => {
      expect(scrub('MRN is 5520918, 45 minutes')).toBe('MRN is [MRN], 45 minutes');
    });
  });

  describe('clean text', () => {
    it('leaves clinical prose untouched', () => {
      const note = 'Patient reports improved gait. 3x10 squats. Pain 2/10.';
      expect(scrub(note)).toBe(note);
    });
    it('returns no spans for empty input', () => {
      expect(detectRegexPII('')).toEqual([]);
    });
  });

  describe('multiple + overlapping', () => {
    it('flags several identifiers in one pass', () => {
      const text = 'Email jane@x.com or call 415-555-0132';
      expect(scrub(text)).toBe('Email [EMAIL] or call [PHONE]');
    });
  });
});
