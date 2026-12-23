import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LOCAL_WHISPER_ACCURATE_MODEL as SMALL,
  LOCAL_WHISPER_DEFAULT_MODEL as TINY,
  canUseAccurateModel,
  transcribeFloat32Parallel,
} from './localWhisper';

interface Msg {
  id: number;
  type: 'preload' | 'transcribe';
  model: string;
}

/** Answers every job on a microtask, unless `reply` says otherwise. */
class FakeWorker {
  static all: FakeWorker[] = [];
  static reply: (m: Msg) => 'result' | 'error' | 'silent' = () => 'result';
  messages: Msg[] = [];
  terminated = false;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: { message: string }) => void) | null = null;
  constructor() {
    FakeWorker.all.push(this);
  }
  postMessage(m: Msg) {
    this.messages.push(m);
    const type = FakeWorker.reply(m);
    if (type === 'silent') return;
    queueMicrotask(() =>
      this.onmessage?.({ data: { id: m.id, type, text: m.model, error: 'boom' } }),
    );
  }
  terminate() {
    this.terminated = true;
  }
}

const chunks = (n: number) => Array.from({ length: n }, () => new Float32Array(4));

beforeEach(() => {
  FakeWorker.all = [];
  FakeWorker.reply = () => 'result';
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('navigator', { hardwareConcurrency: 16, userAgent: 'Windows', maxTouchPoints: 0 });
});
afterEach(() => vi.unstubAllGlobals());

describe('accurate model pass', () => {
  it('preloads one worker, then runs its own workers and terminates them', async () => {
    expect(await transcribeFloat32Parallel(chunks(4), SMALL)).toEqual(Array(4).fill(SMALL));
    expect(FakeWorker.all).toHaveLength(3);
    expect(FakeWorker.all[0].messages[0].type).toBe('preload');
    expect(FakeWorker.all.every((w) => w.terminated)).toBe(true);
    // No tiny.en load: the loader and its singleton are not involved.
    expect(FakeWorker.all.flatMap((w) => w.messages).every((m) => m.model === SMALL)).toBe(true);
  });

  it('reports download progress across files, and none for a cached load', async () => {
    FakeWorker.reply = (m) => (m.type === 'preload' ? 'silent' : 'result');
    const labels: (string | undefined)[] = [];
    const pass = transcribeFloat32Parallel(chunks(1), SMALL, (_d, _t, s) => labels.push(s));
    const [worker] = FakeWorker.all;
    const { id } = worker.messages[0];
    const send = (status: string, loaded: number, total: number) =>
      worker.onmessage!({ data: { id, type: 'progress', status, loaded, total } });
    send('progress', 90, 90); // a cached file, read in one piece
    send('progress_total', 90, 250);
    expect(labels).toEqual([]);
    send('progress', 35, 160);
    send('progress_total', 125, 250);
    send('progress_total', 125.1, 250); // same percentage: no second update
    expect(labels).toEqual(['Downloading higher accuracy model (50%)']);
    worker.onmessage!({ data: { id, type: 'result', text: '' } });
    await pass;
  });

  it('throws when any one chunk fails', async () => {
    let jobs = 0;
    FakeWorker.reply = (m) => (m.type === 'transcribe' && ++jobs === 2 ? 'error' : 'result');
    await expect(transcribeFloat32Parallel(chunks(4), SMALL)).rejects.toThrow('boom');
    expect(FakeWorker.all.every((w) => w.terminated)).toBe(true);
  });

  it('terminates its workers as soon as the signal aborts', async () => {
    FakeWorker.reply = (m) => (m.type === 'preload' ? 'result' : 'silent');
    const controller = new AbortController();
    const pass = transcribeFloat32Parallel(chunks(2), SMALL, undefined, controller.signal);
    await vi.waitFor(() => expect(FakeWorker.all).toHaveLength(2));
    controller.abort();
    expect(FakeWorker.all.every((w) => w.terminated)).toBe(true);
    await expect(pass).rejects.toThrow();
  });

  it("an owned worker's crash leaves the live preview's job running", async () => {
    FakeWorker.reply = (m) => (m.type === 'preload' && m.model === TINY ? 'result' : 'silent');
    const live = transcribeFloat32Parallel(chunks(1), TINY);
    await vi.waitFor(() => expect(FakeWorker.all[0]?.messages).toHaveLength(2));
    const accurate = transcribeFloat32Parallel(chunks(1), SMALL);
    FakeWorker.all.at(-1)!.onerror!({ message: 'out of memory' });
    await expect(accurate).rejects.toThrow('out of memory');

    const [singleton] = FakeWorker.all;
    singleton.onmessage!({ data: { id: singleton.messages[1].id, type: 'result', text: 'ok' } });
    expect(await live).toEqual(['ok']);
  });
});

describe('canUseAccurateModel', () => {
  it.each([
    ['a desktop', { hardwareConcurrency: 8, userAgent: 'Windows' }, true],
    ['a phone', { hardwareConcurrency: 8, userAgent: 'iPhone Mobile' }, false],
    ['an iPad', { hardwareConcurrency: 8, userAgent: 'Macintosh', maxTouchPoints: 5 }, false],
    ['4 cores', { hardwareConcurrency: 4, userAgent: 'Windows' }, false],
    ['2 GB', { hardwareConcurrency: 8, deviceMemory: 2, userAgent: 'Windows' }, false],
  ])('%s', (_name, nav, expected) => {
    vi.stubGlobal('navigator', nav);
    expect(canUseAccurateModel()).toBe(expected);
  });
});
