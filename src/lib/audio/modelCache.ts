// Shared IndexedDB cache for downloaded model files.
//
// Imported by BOTH the Whisper worker (read/write during download) and the main
// thread (clear for self-heal + the Settings "Clear & re-download" control), so
// it must only use APIs available in both contexts — `indexedDB` is global in
// window and worker scopes alike. See ADR-0002 and docs/invariants.md.
//
// This is the *sole* cache layer for the model weights: the Workbox SW matches
// `/api/model/*` as NetworkOnly, so nothing else stores them. Errors are always
// swallowed — a cache failure must never block model loading.

export const MODEL_CACHE_DB = 'ptscribe-model-cache';
const STORE = 'files';

// Reserved key (never collides with file URLs, which start with the model host).
const META_VERSION_KEY = '__cache_version__';

/** Bump to evict all cached model files on a deliberate model swap. */
export const CACHE_VERSION = 1;

export type CacheEntry = { buffer: ArrayBuffer; contentType: string };

// Written as a Blob because Chrome rejects any stored value over ~133 MB, and
// whisper-small.en's decoder is 157 MB. Older entries hold a plain ArrayBuffer.
type StoredEntry = { buffer: ArrayBuffer | Blob; contentType: string };

let _db: IDBDatabase | null = null;

function openDB(): Promise<IDBDatabase> {
  if (_db) return Promise.resolve(_db);
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(MODEL_CACHE_DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => {
      _db = req.result;
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function cacheGet(key: string): Promise<CacheEntry | null> {
  try {
    const db = await openDB();
    const stored = await new Promise<StoredEntry | undefined>((resolve) => {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
      req.onsuccess = () => resolve(req.result as StoredEntry | undefined);
      req.onerror = () => resolve(undefined);
    });
    if (!stored) return null;
    const { buffer, contentType } = stored;
    return { buffer: buffer instanceof Blob ? await buffer.arrayBuffer() : buffer, contentType };
  } catch {
    return null;
  }
}

export async function cachePut(key: string, entry: CacheEntry): Promise<void> {
  try {
    const db = await openDB();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      // Not the request's success: a worker terminated before the commit loses the write.
      tx.oncomplete = () => resolve();
      tx.onabort = () => resolve();
      const stored: StoredEntry = { ...entry, buffer: new Blob([entry.buffer]) };
      tx.objectStore(STORE).put(stored, key);
    });
  } catch {
    // best-effort
  }
}

/**
 * Empty the cache. Uses `store.clear()` rather than `deleteDatabase` so it works
 * even while another context (the worker) holds an open handle to the same DB.
 */
export async function clearModelCache(): Promise<void> {
  try {
    const db = await openDB();
    await new Promise<void>((resolve) => {
      const req = db.transaction(STORE, 'readwrite').objectStore(STORE).clear();
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    });
  } catch {
    // best-effort
  }
}

/**
 * Clear the cache if the persisted version differs from {@link CACHE_VERSION},
 * then stamp the current version. Call once before serving cached files so a
 * model swap can't return stale weights. Resolves even on error (best-effort).
 */
export async function ensureCacheVersion(): Promise<void> {
  try {
    const db = await openDB();
    const stored = await new Promise<number | undefined>((resolve) => {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(META_VERSION_KEY);
      req.onsuccess = () => resolve(req.result as number | undefined);
      req.onerror = () => resolve(undefined);
    });
    if (stored === CACHE_VERSION) return;
    await clearModelCache();
    await new Promise<void>((resolve) => {
      const req = db
        .transaction(STORE, 'readwrite')
        .objectStore(STORE)
        .put(CACHE_VERSION, META_VERSION_KEY);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    });
  } catch {
    // best-effort
  }
}

const HF_HOST = 'https://huggingface.co';

/** The SPA fallback answers unknown paths with HTML and a 200; that is never a model file. */
const isModelFile = (res: Response) =>
  res.ok && !res.headers.get('Content-Type')?.startsWith('text/html');

// The cache writes started by createModelFetch, which nothing else awaits.
let cacheWrites: Promise<unknown> = Promise.resolve();

/** Resolves once every cache write started so far has finished. Never rejects. */
export function cacheWritesSettled(): Promise<void> {
  return cacheWrites.then(() => {});
}

/**
 * Cache-first fetch for model files: IndexedDB, then our Worker (`modelHost`),
 * then HuggingFace if the Worker has no copy. Other URLs pass straight through.
 */
export function createModelFetch(modelHost: string, fetchImpl: typeof fetch) {
  // A stale weight from an old CACHE_VERSION must be evicted before any read.
  const cacheReady = ensureCacheVersion();

  return async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (!url.startsWith(`${modelHost}/`)) return fetchImpl(input, init);

    await cacheReady;
    const cached = await cacheGet(url);
    if (cached) {
      return new Response(cached.buffer, {
        headers: {
          'Content-Type': cached.contentType,
          'Content-Length': String(cached.buffer.byteLength),
        },
      });
    }

    let response = await fetchImpl(input, init);
    if (!isModelFile(response)) {
      const fallback = await fetchImpl(HF_HOST + url.slice(modelHost.length), init).catch(
        () => null,
      );
      if (fallback) response = fallback;
    }

    // transformers probes sizes with `Range: bytes=0-0`; caching that reply would
    // store one byte as the whole file.
    const partial = response.status !== 200 || new Headers(init?.headers).has('Range');
    if (partial || !isModelFile(response) || !response.body) return response;

    // Tee so transformers streams the download (its progress events depend on it)
    // while the other branch fills the cache. A broken download rejects, uncached.
    const contentType = response.headers.get('Content-Type') ?? 'application/octet-stream';
    const [forModel, forCache] = response.body.tee();
    const write = new Response(forCache)
      .arrayBuffer()
      .then((buffer) => cachePut(url, { buffer, contentType }))
      .catch(() => {});
    cacheWrites = Promise.all([cacheWrites, write]);
    return new Response(forModel, { status: 200, headers: response.headers });
  };
}
