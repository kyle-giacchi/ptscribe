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

/** A mono 16-bit WAV with a tone, so silence removal keeps it. */
function wav(seconds: number): Buffer {
  const rate = 16_000;
  const samples = rate * seconds;
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + samples * 2, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    buf.writeInt16LE(Math.round(12_000 * Math.sin((2 * Math.PI * 220 * i) / rate)), 44 + i * 2);
  }
  return buf;
}

test('audio uploaded to a finalized session replaces its transcript', async ({ page }) => {
  test.setTimeout(45_000);
  await stubNetwork(page);
  const SECOND = 'Second file adds a home exercise plan.';
  let heard = TRANSCRIPT;
  // The worker asks for its answer each time, so the second pass can differ.
  await page.route('**/__heard', (route) => route.fulfill({ body: heard }));
  await page.route('**/whisper.worker.ts*', async (route) =>
    route.fulfill({
      response: await route.fetch(),
      body: `self.onmessage = async ({ data: { id, type } }) => {
        const text = type === 'preload' ? '' : await (await fetch('/__heard')).text();
        self.postMessage({ id, type: 'result', text });
      };`,
    }),
  );
  const upload = (name: string) =>
    page
      .locator('input[type="file"]')
      .first()
      .setInputFiles({ name, mimeType: 'audio/wav', buffer: wav(3) });

  await openDemoSession(page);
  await upload('first.wav');
  await expect(page.getByText(TRANSCRIPT).first()).toBeVisible({ timeout: 20_000 });
  await generateNote(page);
  await page.getByRole('button', { name: 'Sign & export' }).click();
  await page.getByRole('button', { name: 'Keep exploring' }).click();
  await expect(page.getByRole('button', { name: 'Unlock' })).toBeVisible();

  heard = SECOND;
  await page.getByRole('button', { name: 'Add clip menu' }).click();
  await upload('second.wav');
  await expect(page.getByText(SECOND).first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(TRANSCRIPT)).toHaveCount(0);

  await page.reload();
  await page.getByRole('button', { name: 'Continue session' }).click();
  await page.getByRole('button', { name: 'Return to Notes' }).click();
  await expect(page.getByText(SECOND).first()).toBeVisible({ timeout: 20_000 });
});
