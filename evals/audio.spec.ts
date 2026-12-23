import { test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { visits, withHarness } from './browser';

test('encode visit audio', () =>
  withHarness(async (page) => {
    for (const { id, room } of visits) {
      const base64 = await page.evaluate(
        ([visit, noise, others]) => window.evalHarness.encodeAudio(visit, noise, others),
        [id, room, visits.map((v) => v.id).filter((other) => other !== id)] as const,
      );
      writeFileSync(`evals/audio/${id}.webm`, Buffer.from(base64, 'base64'));
    }
  }));
