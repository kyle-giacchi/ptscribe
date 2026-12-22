/** One fictional visit in visits.json. A number in `lines` is that many seconds of silence. */
export interface Visit {
  id: string;
  room: string;
  lines: (string | number)[];
  /** Clinical details the transcript must keep, and scrubbing must not remove. */
  facts: string[];
  /** Identifiers scrubbing must remove. */
  pii: string[];
}

/** Every list holds the labels that went wrong, so a baseline diff names them. */
export interface VisitScore {
  /** Word error rate, percent, after both sides are normalized. */
  werPct: number;
  factsMissed: string[];
  /** Heard correctly, then removed by the deep scan. */
  factsScrubbed: string[];
  /** Identifiers left after the automatic pattern pass. */
  piiLeftQuick: string[];
  /** Identifiers left after the deep scan, which includes the pattern pass. */
  piiLeftDeep: string[];
  /** Identifiers the transcriber wrote differently, so no leak can be confirmed or ruled out. */
  piiMisheard: string[];
  /** Deep-scan misses on the script itself: scrubber quality without transcription errors. */
  piiLeftOnScript: string[];
}

const UNITS =
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
    ' ',
  );
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const ALIASES: Record<string, string> = {
  dr: 'doctor',
  ok: 'okay',
  alright: 'all right',
  st: 'saint',
  once: '1 time',
  twice: '2 times',
};

/** One spelling for things a transcriber may write several ways: "three"/"3", "14th"/"14", "97%". */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/%/g, ' percent ')
    .replace(/°/g, ' degrees ')
    .replace(/\+/g, ' plus ')
    .replace(/(\d)\s*\/\s*(\d)/g, '$1 out of $2')
    .replace(/(\d)(?:st|nd|rd|th)\b/g, '$1')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .map((w) => {
      if (UNITS.includes(w)) return String(UNITS.indexOf(w));
      if (TENS.includes(w)) return String((TENS.indexOf(w) + 2) * 10);
      return ALIASES[w] ?? w;
    })
    .join(' ')
    .replace(/\b([2-9])0 ([1-9])\b(?! (?:out of|sets?|times?)\b)/g, '$1$2');
}

/** The words of a visit as they should be transcribed. */
export const scriptText = (visit: Visit): string =>
  visit.lines
    .filter((l) => typeof l === 'string')
    .map((l) => l.slice(3))
    .join(' ');

function has(text: string, phrase: string): boolean {
  const t = normalize(text);
  const p = normalize(phrase);
  // Numbers get grouped freely ("415, 555-0132"), so compare those without spaces.
  if (/\d{3}/.test(p)) return t.replaceAll(' ', '').includes(p.replaceAll(' ', ''));
  return ` ${t} `.includes(` ${p} `);
}

export const missing = (text: string, phrases: string[]) => phrases.filter((p) => !has(text, p));
export const present = (text: string, phrases: string[]) => phrases.filter((p) => has(text, p));

export function werPct(reference: string, heard: string): number {
  const ref = normalize(reference).split(' ');
  const hyp = normalize(heard).split(' ').filter(Boolean);
  let prev = [0, ...hyp.map((_, j) => j + 1)];
  ref.forEach((word, i) => {
    const row = [i + 1];
    hyp.forEach((h, j) => {
      row.push(Math.min(prev[j + 1] + 1, row[j] + 1, prev[j] + (word === h ? 0 : 1)));
    });
    prev = row;
  });
  return Math.round((prev[hyp.length] / ref.length) * 1000) / 10;
}

export interface Scrubbed {
  quick: string;
  deep: string;
}

export function scoreVisit(
  visit: Visit,
  transcript: string,
  scrubbed: Scrubbed,
  scrubbedScript: Scrubbed,
): VisitScore {
  const heard = present(transcript, visit.facts);
  return {
    werPct: werPct(scriptText(visit), transcript),
    factsMissed: missing(transcript, visit.facts),
    factsScrubbed: missing(scrubbed.deep, heard),
    piiLeftQuick: present(scrubbed.quick, visit.pii),
    piiLeftDeep: present(scrubbed.deep, visit.pii),
    piiMisheard: missing(transcript, visit.pii),
    piiLeftOnScript: present(scrubbedScript.deep, visit.pii),
  };
}

/**
 * Labels that entered (worse) or left (better) each list since the baseline. `revealed` ones
 * could not be judged before because the transcriber had lost them, so they are not a regression.
 */
export function compare(before: VisitScore, now: VisitScore) {
  const better: string[] = [];
  const worse: string[] = [];
  const revealed: string[] = [];
  const lost = [...before.factsMissed, ...before.piiMisheard];
  const lists = [
    'factsMissed',
    'factsScrubbed',
    'piiLeftQuick',
    'piiLeftDeep',
    'piiMisheard',
    'piiLeftOnScript',
  ] as const;
  for (const key of lists) {
    better.push(...before[key].filter((x) => !now[key].includes(x)).map((x) => `${key}: ${x}`));
    for (const x of now[key].filter((label) => !before[key].includes(label))) {
      const judgedBefore = key === 'piiLeftOnScript' || !lost.includes(x);
      (judgedBefore ? worse : revealed).push(`${key}: ${x}`);
    }
  }
  return { better, worse, revealed };
}
