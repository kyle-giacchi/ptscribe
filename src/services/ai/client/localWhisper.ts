import { clearModelCache } from '@/lib/audio/modelCache';

export const LOCAL_WHISPER_DEFAULT_MODEL = 'Xenova/whisper-tiny.en';
export const LOCAL_WHISPER_ACCURATE_MODEL = 'Xenova/whisper-small.en';

interface TranscribeResult {
  text: string;
  source: 'whisper' | 'webspeech' | 'manual';
}

type OutMsg =
  | { id: number; type: 'progress'; status: string; name?: string; loaded?: number; total?: number }
  | { id: number; type: 'result'; text: string }
  | { id: number; type: 'error'; error: string };

type PendingEntry = {
  /** The worker running the job, so a crash rejects only its own jobs. */
  worker: Worker;
  resolve: (text: string) => void;
  reject: (err: Error) => void;
  onProgress?: (msg: string) => void;
  /** Raw download/load progress, used by the preload path to drive a progress bar. */
  onRawProgress?: (status: string, loaded?: number, total?: number) => void;
  timer?: ReturnType<typeof setTimeout>;
};

// Generous limit: covers cold model download (~40 MB) + inference on slow devices.
const TRANSCRIBE_TIMEOUT_MS = 300_000;

let _worker: Worker | null = null;
let _idCounter = 0;
const _pending = new Map<number, PendingEntry>();

// Pool of workers for parallel chunk dispatch. Shared _pending / _idCounter
// keep IDs unique across all workers so routing is correct.
const _pool: Worker[] = [];

/** Under 4 GB of memory, or 4 cores or fewer. */
function isLowEndDevice(): boolean {
  const mem = (navigator as { deviceMemory?: number }).deviceMemory;
  return (mem !== undefined && mem < 4) || (navigator.hardwareConcurrency ?? 2) <= 4;
}

/**
 * Whether this device may run the accurate model. Settings sync across devices,
 * so a phone can receive the setting as on.
 */
export function canUseAccurateModel(): boolean {
  const ua = navigator.userAgent;
  // iPadOS identifies as a Mac; only the touch points give it away.
  const mobile =
    /iphone|ipad|ipod|android|mobi/i.test(ua) ||
    (ua.includes('Macintosh') && navigator.maxTouchPoints > 1);
  return !mobile && !isLowEndDevice();
}

function calcPoolSize(chunkCount: number): number {
  // Low-end → sequential only
  if (isLowEndDevice()) return 1;
  const cores = navigator.hardwareConcurrency;
  // Mid-range → up to 2 parallel workers
  if (cores <= 8) return Math.min(chunkCount, 2);
  // High-end → up to 3 parallel workers
  return Math.min(chunkCount, 3);
}

function wireWorker(w: Worker): Worker {
  w.onmessage = (e: MessageEvent<OutMsg>) => {
    const msg = e.data;
    const entry = _pending.get(msg.id);
    if (!entry) return;
    if (msg.type === 'progress') {
      entry.onRawProgress?.(msg.status, msg.loaded, msg.total);
      // transformers.js emits 'progress' (with loaded/total) while a file streams
      // in, and 'initiate'/'download' as it queues up — never 'downloading'/'loading'.
      if (msg.status === 'progress' && msg.loaded != null && msg.total != null) {
        const pct = Math.round((msg.loaded / msg.total) * 100);
        entry.onProgress?.(`Downloading model (${pct}%)`);
      } else if (msg.status === 'initiate' || msg.status === 'download') {
        entry.onProgress?.('Loading model…');
      }
    } else if (msg.type === 'result') {
      clearTimeout(entry.timer);
      _pending.delete(msg.id);
      entry.resolve(msg.text);
    } else if (msg.type === 'error') {
      clearTimeout(entry.timer);
      _pending.delete(msg.id);
      entry.reject(new Error(msg.error));
    }
  };
  w.onerror = (e) => {
    for (const [id, entry] of _pending) {
      if (entry.worker !== w) continue;
      clearTimeout(entry.timer);
      entry.reject(new Error(e.message || 'Worker crashed'));
      _pending.delete(id);
    }
    // Remove this worker from the pool on crash
    const idx = _pool.indexOf(w);
    if (idx !== -1) _pool.splice(idx, 1);
    if (w === _worker) _worker = null;
  };
  return w;
}

function createWorker(): Worker {
  return wireWorker(
    new Worker(new URL('../../../lib/audio/whisper.worker.ts', import.meta.url), {
      type: 'module',
    }),
  );
}

function getWorker(): Worker {
  if (_worker) return _worker;
  _worker = createWorker();
  return _worker;
}

/**
 * Terminate every worker (singleton + pool) and reject any in-flight requests.
 * Used only by the self-heal path — a worker that loaded a corrupt model holds
 * the broken pipeline in memory, so the next attempt must start from a fresh
 * worker after the cache is cleared. NOT part of any reset path; the model cache
 * itself is app-global and must survive resets (see ADR-0002).
 */
function teardownWorkers(): void {
  for (const [id, entry] of _pending) {
    clearTimeout(entry.timer);
    entry.reject(new Error('Whisper worker torn down'));
    _pending.delete(id);
  }
  for (const w of _pool) w.terminate();
  _pool.length = 0;
  _worker?.terminate();
  _worker = null;
}

/** Load `model` into `worker`, downloading it if it is not cached. */
function preload(
  worker: Worker,
  model: string,
  onRawProgress: PendingEntry['onRawProgress'],
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const id = ++_idCounter;
    _pending.set(id, { worker, resolve: () => resolve(), reject, onRawProgress });
    worker.postMessage({ id, type: 'preload', model });
  });
}

/** Terminate workers one call owns, rejecting whatever they were still doing. */
function releaseWorkers(workers: Worker[]): void {
  for (const [id, entry] of _pending) {
    if (!workers.includes(entry.worker)) continue;
    entry.reject(new Error('Whisper worker released'));
    _pending.delete(id);
  }
  for (const w of workers) w.terminate();
}

function downloadProgress(onText: (msg: string) => void): PendingEntry['onRawProgress'] {
  let downloading = false;
  let shown = -1;
  return (status, loaded, total) => {
    if (loaded == null || !total || loaded >= total) return;
    // A cached file is read in one piece, so only a real download reports part of a file.
    if (status === 'progress') downloading = true;
    // The total spans both model files, which download at once.
    else if (status === 'progress_total' && downloading) {
      const percent = Math.round((loaded / total) * 100);
      // A download can report 100,000+ times; redrawing a toast that often makes React throw.
      if (percent === shown) return;
      shown = percent;
      onText(`Downloading higher accuracy model (${percent}%)`);
    }
  };
}

let _accurateDownload: Promise<void> | null = null;

/** Fetch the accurate model into the cache. Calls made while one runs share it. */
export function downloadAccurateModel(onProgress?: (msg: string) => void): Promise<void> {
  if (_accurateDownload) return _accurateDownload;
  const worker = createWorker();
  _accurateDownload = preload(
    worker,
    LOCAL_WHISPER_ACCURATE_MODEL,
    downloadProgress((msg) => onProgress?.(msg)),
  ).finally(() => {
    releaseWorkers([worker]);
    _accurateDownload = null;
  });
  return _accurateDownload;
}

// ── WhisperLoader ─────────────────────────────────────────────────────────────

export class WhisperExhaustedError extends Error {
  constructor() {
    super('Whisper unavailable — model failed to load');
    this.name = 'WhisperExhaustedError';
  }
}

type WhisperLoadStatus = 'idle' | 'loading' | 'ready' | 'exhausted';

/** Coarse preload progress for UI (the "Checking your setup" gate). */
interface WhisperPreloadProgress {
  phase: 'downloading' | 'loading' | 'ready';
  /** 0–100 while downloading; undefined otherwise. */
  pct?: number;
  loadedBytes?: number;
  totalBytes?: number;
}

class WhisperLoader {
  private _status: WhisperLoadStatus = 'idle';
  // Null until the first ensureReady() call; non-null while loading or after settling.
  private _promise: Promise<void> | null = null;
  private readonly _model: string;
  private readonly _maxAttempts: number;
  private readonly _listeners = new Set<(p: WhisperPreloadProgress) => void>();
  private _lastProgress: WhisperPreloadProgress | null = null;

  constructor(model: string, maxAttempts: number) {
    this._model = model;
    this._maxAttempts = maxAttempts;
  }

  get status(): WhisperLoadStatus {
    return this._status;
  }

  /**
   * Subscribe to preload progress. Fires immediately with the last known
   * progress (or a synthetic `ready` if already loaded). Returns an unsubscribe.
   */
  onProgress(cb: (p: WhisperPreloadProgress) => void): () => void {
    this._listeners.add(cb);
    if (this._status === 'ready') cb({ phase: 'ready' });
    else if (this._lastProgress) cb(this._lastProgress);
    return () => {
      this._listeners.delete(cb);
    };
  }

  private _emit(p: WhisperPreloadProgress): void {
    this._lastProgress = p;
    for (const cb of [...this._listeners]) cb(p);
  }

  /**
   * Allow a fresh load attempt after the loader has exhausted its retries.
   * No-op while a load is in flight so we never interrupt an active download.
   */
  reset(): void {
    if (this._status === 'loading') return;
    this._status = 'idle';
    this._promise = null;
    this._lastProgress = null;
  }

  /**
   * Hard reset for the Settings "Clear & re-download model" control: tear down
   * the workers and force the loader back to idle even from a 'ready' state, so
   * the next ensureReady() re-downloads. Caller is responsible for clearing the
   * model cache first. No-op while a load is in flight.
   */
  forceReset(): void {
    if (this._status === 'loading') return;
    teardownWorkers();
    this._status = 'idle';
    this._promise = null;
    this._lastProgress = null;
  }

  /**
   * Returns a Promise that resolves when the Whisper pipeline is ready.
   * Idempotent — multiple callers get the same in-flight promise.
   * On first failure the loader auto-retries once; only rejects after both
   * attempts fail, at which point status transitions to 'exhausted'.
   */
  ensureReady(): Promise<void> {
    if (this._status === 'ready') return Promise.resolve();
    if (this._status === 'exhausted') return Promise.reject(new WhisperExhaustedError());
    if (this._promise) return this._promise;

    this._status = 'loading';
    this._promise = this._loadWithRetry(1);
    return this._promise;
  }

  private async _loadWithRetry(attempt: number): Promise<void> {
    try {
      await this._doLoad();
      this._status = 'ready';
      this._emit({ phase: 'ready' });
    } catch (err) {
      if (attempt < this._maxAttempts) {
        return this._loadWithRetry(attempt + 1);
      }
      // Both auto-attempts failed — treat as a corrupt cache rather than a
      // transient blip. Tear down the worker holding the broken pipeline and
      // evict the cache so the next manual retry re-downloads clean. Clearing an
      // empty cache (a first-download network failure) is a harmless no-op, so
      // this stays well-targeted to genuine corruption. See ADR-0002.
      this._status = 'exhausted';
      teardownWorkers();
      await clearModelCache();
      throw err;
    }
  }

  private _doLoad(): Promise<void> {
    return preload(getWorker(), this._model, (status, loaded, total) => {
      // transformers.js statuses: 'initiate' → 'download' → 'progress'
      // (carries loaded/total) → 'done'. The big .onnx weights dominate, so
      // the latest file's loaded/total drives the bar.
      if (status === 'progress' && loaded != null && total != null) {
        this._emit({
          phase: 'downloading',
          pct: Math.round((loaded / total) * 100),
          loadedBytes: loaded,
          totalBytes: total,
        });
      } else if (status === 'initiate' || status === 'download') {
        this._emit({ phase: 'loading' });
      }
    });
  }
}

export const whisperLoader = new WhisperLoader(LOCAL_WHISPER_DEFAULT_MODEL, 2);

/**
 * Clear & re-download the Whisper model (Settings control). Tears down workers,
 * evicts the IDB cache, resets the loader, then kicks off a fresh download.
 * No-op (rejects) while a load is in flight — the caller (Settings) gates this
 * behind a "no active recording/transcription" guard. Resolves when the fresh
 * model is ready, or rejects if the re-download fails.
 */
export async function clearWhisperModelCache(): Promise<void> {
  if (whisperLoader.status === 'loading') {
    throw new Error('Model is currently loading — try again in a moment.');
  }
  whisperLoader.forceReset();
  await clearModelCache();
  return whisperLoader.ensureReady();
}

// ── Audio utilities ───────────────────────────────────────────────────────────

/**
 * Decode-only AudioContext, shared across calls. Constructing one per chunk is
 * expensive and browsers cap concurrent contexts (~6 in Chrome); the live path
 * calls this once per utterance for a whole session, and `voiceDetector` already
 * holds a second context for the analyser. Never closed — it is reused.
 */
let decodeCtx: AudioContext | null = null;

function getDecodeContext(): AudioContext {
  // Safari closes/suspends contexts on backgrounding, so re-create a dead one.
  if (!decodeCtx || decodeCtx.state === 'closed') decodeCtx = new AudioContext();
  return decodeCtx;
}

export async function blobToFloat32(blob: Blob): Promise<Float32Array> {
  const arrayBuffer = await blob.arrayBuffer();
  const decoded = await getDecodeContext().decodeAudioData(arrayBuffer);
  const TARGET_SR = 16000;
  const offlineCtx = new OfflineAudioContext(1, Math.ceil(decoded.duration * TARGET_SR), TARGET_SR);
  const source = offlineCtx.createBufferSource();
  source.buffer = decoded;
  source.connect(offlineCtx.destination);
  source.start();
  const resampled = await offlineCtx.startRendering();
  return resampled.getChannelData(0).slice();
}

// ── Transcription functions ───────────────────────────────────────────────────

/** Send a pre-decoded 16 kHz mono Float32Array directly to the Whisper worker,
 *  bypassing the blob-decode step. Used by the parallel chunk pool below. */
async function transcribeFloat32(
  audio: Float32Array,
  model = LOCAL_WHISPER_DEFAULT_MODEL,
  onProgress?: (msg: string) => void,
): Promise<TranscribeResult> {
  await whisperLoader.ensureReady();
  const worker = getWorker();
  const id = ++_idCounter;
  const text = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      _pending.delete(id);
      reject(new Error('Transcription timed out'));
    }, TRANSCRIBE_TIMEOUT_MS);
    _pending.set(id, { worker, resolve, reject, onProgress, timer });
    worker.postMessage({ id, type: 'transcribe', audio, model }, [audio.buffer]);
  });
  return { text, source: 'whisper' };
}

export async function transcribeLocally(
  blob: Blob,
  model = LOCAL_WHISPER_DEFAULT_MODEL,
  onProgress?: (msg: string) => void,
): Promise<TranscribeResult> {
  await whisperLoader.ensureReady();
  const audio = await blobToFloat32(blob);
  const worker = getWorker();
  const id = ++_idCounter;

  const text = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      _pending.delete(id);
      reject(new Error('Transcription timed out'));
    }, TRANSCRIBE_TIMEOUT_MS);
    _pending.set(id, { worker, resolve, reject, onProgress, timer });
    worker.postMessage({ id, type: 'transcribe', audio, model }, [audio.buffer]);
  });

  return { text, source: 'whisper' };
}

/**
 * Transcribe with workers this call creates and terminates, so the live
 * preview's worker never swaps models. Any failed chunk throws: the caller
 * falls back to the standard model, and a silent gap would be worse.
 */
async function transcribeWithOwnWorkers(
  chunks: Float32Array[],
  model: string,
  onProgress?: (completed: number, total: number, status?: string) => void,
  signal?: AbortSignal,
): Promise<string[]> {
  signal?.throwIfAborted();
  const workers: Worker[] = [];
  const release = () => releaseWorkers(workers);
  signal?.addEventListener('abort', release, { once: true });
  try {
    workers.push(createWorker());
    // Alone first: its download fills the cache the other workers load from.
    await preload(
      workers[0],
      model,
      downloadProgress((msg) => onProgress?.(0, chunks.length, msg)),
    );
    signal?.throwIfAborted();
    onProgress?.(0, chunks.length);
    while (workers.length < Math.min(calcPoolSize(chunks.length), chunks.length)) {
      workers.push(createWorker());
    }

    const results: string[] = new Array(chunks.length);
    let next = 0;
    let completed = 0;
    await Promise.all(
      workers.map(async (worker) => {
        while (next < chunks.length) {
          signal?.throwIfAborted();
          const i = next++;
          results[i] = await new Promise<string>((resolve, reject) => {
            const id = ++_idCounter;
            _pending.set(id, { worker, resolve, reject });
            worker.postMessage({ id, type: 'transcribe', audio: chunks[i], model }, [
              chunks[i].buffer,
            ]);
          });
          onProgress?.(++completed, chunks.length);
        }
      }),
    );
    return results;
  } finally {
    signal?.removeEventListener('abort', release);
    release();
  }
}

/**
 * Dispatch multiple pre-decoded chunks to a device-capability-sized worker pool
 * in parallel, then return results in chunk order. Falls back to sequential on
 * low-memory or low-core devices. Failed chunks return '' rather than throwing.
 * Any model but the default goes through `transcribeWithOwnWorkers` instead.
 *
 * Each chunk must already be a `.slice()` (own buffer) so transfer is safe.
 */
export async function transcribeFloat32Parallel(
  chunks: Float32Array[],
  model: string,
  onProgress?: (completed: number, total: number, status?: string) => void,
  signal?: AbortSignal,
): Promise<string[]> {
  if (model !== LOCAL_WHISPER_DEFAULT_MODEL) {
    return transcribeWithOwnWorkers(chunks, model, onProgress, signal);
  }
  await whisperLoader.ensureReady();
  const n = calcPoolSize(chunks.length);

  if (n <= 1) {
    // Sequential fallback — reuse the singleton worker via transcribeFloat32.
    const results: string[] = [];
    const errors: string[] = [];
    for (let i = 0; i < chunks.length; i++) {
      try {
        const result = await transcribeFloat32(chunks[i], model);
        results.push(result.text);
      } catch (err) {
        errors.push((err as Error).message ?? 'Unknown error');
        results.push('');
      }
      onProgress?.(i + 1, chunks.length);
    }
    if (errors.length === chunks.length) throw new Error(errors[0]);
    return results;
  }

  // Ensure the pool has exactly n workers (create missing ones lazily).
  while (_pool.length < n) {
    _pool.push(createWorker());
  }

  let completed = 0;
  const total = chunks.length;

  const settled = await Promise.allSettled(
    chunks.map((chunk, i) => {
      const worker = _pool[i % n];
      const id = ++_idCounter;
      return new Promise<{ index: number; text: string }>((resolve, reject) => {
        _pending.set(id, {
          worker,
          resolve: (text) => {
            completed++;
            onProgress?.(completed, total);
            resolve({ index: i, text });
          },
          reject: (err) => {
            completed++;
            onProgress?.(completed, total);
            reject(err);
          },
        });
        worker.postMessage({ id, type: 'transcribe', audio: chunk, model }, [chunk.buffer]);
      });
    }),
  );

  // Reconstruct results in original index order; failed chunks → ''.
  const results: string[] = new Array(chunks.length).fill('');
  const errors: string[] = [];
  for (const outcome of settled) {
    if (outcome.status === 'fulfilled') {
      results[outcome.value.index] = outcome.value.text;
    } else {
      errors.push((outcome.reason as Error)?.message ?? 'Unknown error');
    }
  }
  if (errors.length === chunks.length) throw new Error(errors[0]);
  return results;
}
