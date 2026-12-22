import { test, expect, type Page } from '@playwright/test';
import { generateNote, openDemoSession, stubNetwork } from './helpers';

// The headline workflow with audio: record → clip split → stop → finalize → reload.
// Chromium's fake microphone supplies the sound; the Whisper worker is replaced with
// one that answers every request with TRANSCRIPT, so no model is downloaded.

const TRANSCRIPT = 'Patient reports right shoulder pain with overhead reach.';
const SPLIT_AFTER_SEC = 5;

test.use({
  permissions: ['microphone'],
  launchOptions: {
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  },
});

declare global {
  interface Window {
    __micTracks: MediaStreamTrack[];
  }
}

const liveMicTracks = (page: Page) =>
  page.evaluate(() => window.__micTracks.filter((t) => t.readyState === 'live').length);

/** Rows in one object store of the demo profile's audio database. */
const audioRows = (page: Page, store: string) =>
  page.evaluate(async (storeName) => {
    const done = <T>(req: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    let rows = 0;
    for (const { name } of await indexedDB.databases()) {
      if (!name?.startsWith('ptnotes-audio')) continue;
      const db = await done(indexedDB.open(name));
      rows += await done(db.transaction(storeName).objectStore(storeName).count());
      db.close();
    }
    return rows;
  }, store);

test('a split recording is saved, transcribed, and survives finalize + reload', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await stubNetwork(page);
  await page.addInitScript(() => {
    window.__micTracks = [];
    const media = navigator.mediaDevices;
    const real = media.getUserMedia.bind(media);
    media.getUserMedia = async (constraints) => {
      const stream = await real(constraints);
      window.__micTracks.push(...stream.getTracks());
      return stream;
    };
  });
  await page.route('**/whisper.worker.ts*', async (route) =>
    route.fulfill({
      response: await route.fetch(),
      body: `self.onmessage = ({ data: { id, type } }) =>
        self.postMessage({ id, type: 'result', text: type === 'preload' ? '' : ${JSON.stringify(TRANSCRIPT)} });`,
    }),
  );
  // Split after a few seconds instead of 25 minutes.
  await page.route('**/src/lib/audioLimits.ts*', async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    const patched = source.replace(/(MAX_CLIP_DURATION_SEC\s*=\s*)[^;]+/, `$1${SPLIT_AFTER_SEC}`);
    expect(patched).not.toBe(source);
    await route.fulfill({ response, body: patched });
  });

  await openDemoSession(page);
  await page.getByRole('button', { name: 'Start recording' }).click();
  await expect.poll(() => liveMicTracks(page)).toBe(1);

  await expect(page.getByText(/Started a new clip/)).toBeVisible({ timeout: 20_000 });
  expect(await liveMicTracks(page)).toBe(1);
  // Give the second clip some audio, but stop before it splits too.
  await page.waitForTimeout(2_000);
  await page.getByRole('button', { name: 'Finish Recording' }).click();

  await expect.poll(() => liveMicTracks(page)).toBe(0);
  await expect.poll(() => audioRows(page, 'recordings')).toBe(2);
  // Crash-recovery chunks are cleared only once their clip is safely stored.
  await expect.poll(() => audioRows(page, 'recording_chunks')).toBe(0);
  await expect(page.getByText(TRANSCRIPT).first()).toBeVisible({ timeout: 20_000 });

  await generateNote(page);
  await page.getByRole('button', { name: 'Sign & export' }).click();
  await page.getByRole('button', { name: 'Keep exploring' }).click();
  await expect(page.getByRole('button', { name: 'Unlock' })).toBeVisible();

  await page.reload();
  await page.getByRole('button', { name: 'Continue session' }).click();
  await page.getByRole('button', { name: 'Return to Notes' }).click();
  await expect(page.getByRole('button', { name: 'Unlock' })).toBeVisible();
  await expect(page.getByText(TRANSCRIPT).first()).toBeVisible();
  expect(await liveMicTracks(page)).toBe(0);
});
