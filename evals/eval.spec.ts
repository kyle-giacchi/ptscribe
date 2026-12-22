import { expect, test } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { visits, withHarness } from './browser';
import { compare, scoreVisit, scriptText, type VisitScore } from './score';

const BASELINE = 'evals/baseline.json';

interface Run {
  backend: string | null;
  visits: Record<string, VisitScore & { seconds: number }>;
}
type Baseline = Record<string, Run>;

const readBaseline = (): Baseline =>
  existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : {};

const print = (line = '') => process.stdout.write(`${line}\n`);

function printTable(run: Run, before?: Run) {
  const row = (cells: string[]) =>
    print(cells.map((c, i) => (i ? c.padStart(16) : c.padEnd(20))).join(''));
  row([
    '',
    'word errors',
    'facts missed',
    'facts scrubbed',
    'PII misheard',
    'left: patterns',
    'left: deep',
    'time',
  ]);
  for (const visit of visits) {
    const now = run.visits[visit.id];
    const old = before?.visits[visit.id];
    const count = (
      key: 'factsMissed' | 'factsScrubbed' | 'piiMisheard' | 'piiLeftQuick' | 'piiLeftDeep',
    ) =>
      `${old && old[key].length !== now[key].length ? `${old[key].length} > ` : ''}${now[key].length}`;
    row([
      visit.id,
      `${old && old.werPct !== now.werPct ? `${old.werPct} > ` : ''}${now.werPct}%`,
      `${count('factsMissed')}/${visit.facts.length}`,
      count('factsScrubbed'),
      `${count('piiMisheard')}/${visit.pii.length}`,
      `${count('piiLeftQuick')}/${visit.pii.length}`,
      `${count('piiLeftDeep')}/${visit.pii.length}`,
      `${now.seconds}s`,
    ]);
  }
}

test('visits', async () => {
  const testInfo = test.info();
  const model: string = testInfo.project.metadata.model;
  const run: Run = { backend: null, visits: {} };

  await withHarness(async (page) => {
    run.backend = await page.evaluate((m) => window.evalHarness.warmUp(m), model);
    for (const visit of visits) {
      const out = await page.evaluate(
        ([id, m, script]) => window.evalHarness.runVisit(id, m, script),
        [visit.id, model, scriptText(visit)],
      );
      run.visits[visit.id] = {
        ...scoreVisit(visit, out.transcript, out.scrubbed, out.scrubbedScript),
        seconds: Math.round(out.seconds * 10) / 10,
      };
      writeFileSync(
        testInfo.outputPath(`${visit.id}.json`),
        JSON.stringify({ script: scriptText(visit), ...out, score: run.visits[visit.id] }, null, 2),
      );
    }
  });

  const baseline = readBaseline();
  const before = baseline[model];
  print(`\n${model} (${run.backend})`);
  printTable(run, before);

  if (!before || ['all', 'changed'].includes(testInfo.config.updateSnapshots)) {
    writeFileSync(BASELINE, `${JSON.stringify({ ...baseline, [model]: run }, null, 2)}\n`);
    print(`Saved as the baseline in ${BASELINE}.`);
    return;
  }

  // WebGPU and CPU load different weights, so their results are not comparable.
  expect(run.backend, 'baseline was recorded on another backend').toBe(before.backend);
  const worse: string[] = [];
  for (const { id } of visits) {
    const old = before.visits[id];
    if (!old) continue;
    const diff = compare(old, run.visits[id]);
    diff.better.forEach((x) => print(`  better  ${id}  ${x}`));
    diff.worse.forEach((x) => print(`  WORSE   ${id}  ${x}`));
    diff.revealed.forEach((x) => print(`  newly visible  ${id}  ${x}`));
    worse.push(...diff.worse.map((x) => `${id} ${x}`));
  }
  expect(worse, 'worse than the baseline; if intended, run again with -u').toEqual([]);
});
