import { expect, test } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { withHarness } from './browser';
import { scorePii, type PiiCase, type PiiScore } from './pii-score';

const BASELINE = 'evals/pii-baseline.json';

interface Run {
  mb: number;
  seconds: number;
  cases: Record<string, PiiScore>;
}
type Baseline = Record<string, Run>;

const cases: PiiCase[] = JSON.parse(readFileSync('evals/pii-cases.json', 'utf8'));
const print = (line = '') => process.stdout.write(`${line}\n`);

function printTable(runs: Baseline) {
  const row = (cells: (string | number)[]) =>
    print(cells.map((c, i) => (i ? String(c).padStart(15) : String(c).padEnd(18))).join(''));
  const total = cases.reduce((n, c) => n + c.pii.length, 0);
  const count = (run: Run, key: keyof PiiScore) =>
    Object.values(run.cases).reduce((n, c) => n + c[key].length, 0);
  row(['', 'PII left', 'wrongly cut', 'download', 'scan time']);
  Object.entries(runs)
    .sort(([, a], [, b]) => count(a, 'left') - count(b, 'left'))
    .forEach(([name, run]) =>
      row([
        name,
        `${count(run, 'left')}/${total}`,
        count(run, 'extra'),
        `${run.mb} MB`,
        `${run.seconds}s`,
      ]),
    );
}

test('pii', async () => {
  const testInfo = test.info();
  const { name, metadata } = testInfo.project;
  const run: Run = { mb: metadata.mb, seconds: 0, cases: {} };
  const spansByCase: Record<string, { group: string; text: string }[]> = {};

  await withHarness(async (page) => {
    const scan = (text: string) =>
      page.evaluate(([t, model, dtype]) => window.evalHarness.scanText(t, model, dtype), [
        text,
        metadata.model,
        metadata.dtype,
      ] as const);
    // The app gives up on a load after 60 s, but the download goes on and is cached.
    for (let tries = 1; ; tries++) {
      const error = await scan('warm up').then(
        () => null,
        (e: Error) => e,
      );
      if (!error) break;
      if (tries === 14 || !error.message.includes('timed out')) throw error;
    }
    const started = performance.now();
    for (const c of cases) {
      const spans = await scan(c.text);
      run.cases[c.id] = scorePii(c, spans);
      spansByCase[c.id] = spans.map((s) => ({
        group: s.entity_group,
        text: c.text.slice(s.start, s.end),
      }));
    }
    run.seconds = Math.round((performance.now() - started) / 100) / 10;
  });
  writeFileSync(testInfo.outputPath('spans.json'), JSON.stringify(spansByCase, null, 2));

  const baseline: Baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : {};
  const before = baseline[name];
  print(`\n${name}`);
  for (const { id } of cases) {
    const { left, extra } = run.cases[id];
    if (left.length) print(`  left         ${id}: ${left.join(' | ')}`);
    if (extra.length) print(`  wrongly cut  ${id}: ${extra.join(' | ')}`);
  }
  print();
  printTable({ ...baseline, [name]: run });

  if (!before || ['all', 'changed'].includes(testInfo.config.updateSnapshots)) {
    writeFileSync(BASELINE, `${JSON.stringify({ ...baseline, [name]: run }, null, 2)}\n`);
    print(`Saved as the baseline in ${BASELINE}.`);
    return;
  }

  const worse = Object.entries(before.cases).flatMap(([id, old]) =>
    (['left', 'extra'] as const).flatMap((key) =>
      (run.cases[id]?.[key] ?? [])
        .filter((label) => !old[key].includes(label))
        .map((label) => `${id} ${key}: ${label}`),
    ),
  );
  expect(worse, 'worse than the baseline; if intended, run again with -u').toEqual([]);
});
