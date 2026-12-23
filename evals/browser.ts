import { chromium, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import type { Visit } from './score';

export const visits: Visit[] = JSON.parse(readFileSync('evals/visits.json', 'utf8'));

/** Open the harness in a profile that persists, so the app's own model cache survives between runs. */
export async function withHarness(run: (page: Page) => Promise<void>): Promise<void> {
  const context = await chromium.launchPersistentContext(
    'node_modules/.cache/ptscribe/eval-browser',
  );
  try {
    const page = await context.newPage();
    await page.goto('http://localhost:8092/evals/index.html');
    await page.waitForFunction(() => window.evalHarness);
    await run(page);
  } finally {
    await context.close();
  }
}
