import { Blob as NodeBlob } from 'node:buffer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CACHE_VERSION,
  MODEL_CACHE_DB,
  cacheGet,
  cachePut,
  cacheWritesSettled,
  clearModelCache,
  createModelFetch,
  ensureCacheVersion,
} from './modelCache';
import { audioRepository } from '@/services/AudioRepository';

// jsdom's Blob does not survive fake-indexeddb's structured clone; Node's does.
vi.stubGlobal('Blob', NodeBlob);

const STORE = 'files';
const META_VERSION_KEY = '__cache_version__';

function makeEntry(byte: number) {
  const buffer = new Uint8Array([byte, byte, byte]).buffer;
  return { buffer, contentType: 'application/octet-stream' };
}

/** Raw IDB write that bypasses the module — used to seed a stale version stamp. */
function rawPut(key: string, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(MODEL_CACHE_DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onsuccess = () => {
      const db = open.result;
      const req = db.transaction(STORE, 'readwrite').objectStore(STORE).put(value, key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    };
    open.onerror = () => reject(open.error);
  });
}

describe('modelCache', () => {
  beforeEach(async () => {
    await clearModelCache();
  });

  it('round-trips an entry through put/get', async () => {
    await cachePut('https://host/model.onnx', makeEntry(7));
    const got = await cacheGet('https://host/model.onnx');
    expect(got).not.toBeNull();
    expect(new Uint8Array(got!.buffer)).toEqual(new Uint8Array([7, 7, 7]));
    expect(got!.contentType).toBe('application/octet-stream');
  });

  it('stores files as Blobs, which have no 133 MB limit in Chrome', async () => {
    const put = vi.spyOn(IDBObjectStore.prototype, 'put');
    await cachePut('https://host/big.onnx', makeEntry(7));
    expect((put.mock.calls[0][0] as { buffer: unknown }).buffer).toBeInstanceOf(Blob);
    put.mockRestore();
  });

  it('still reads entries saved as a plain ArrayBuffer', async () => {
    await rawPut('https://host/old.onnx', makeEntry(5));
    const got = await cacheGet('https://host/old.onnx');
    expect(new Uint8Array(got!.buffer)).toEqual(new Uint8Array([5, 5, 5]));
  });

  it('returns null on a cache miss', async () => {
    expect(await cacheGet('https://host/absent.onnx')).toBeNull();
  });

  it('clearModelCache empties stored files', async () => {
    await cachePut('https://host/a.onnx', makeEntry(1));
    await clearModelCache();
    expect(await cacheGet('https://host/a.onnx')).toBeNull();
  });

  it('ensureCacheVersion stamps the current version and keeps matching entries', async () => {
    await rawPut(META_VERSION_KEY, CACHE_VERSION);
    await cachePut('https://host/keep.onnx', makeEntry(2));
    await ensureCacheVersion();
    // Version matched, so the cached file must survive.
    expect(await cacheGet('https://host/keep.onnx')).not.toBeNull();
  });

  it('ensureCacheVersion evicts everything when the stored version is stale', async () => {
    await rawPut(META_VERSION_KEY, CACHE_VERSION - 1);
    await cachePut('https://host/stale.onnx', makeEntry(3));
    await ensureCacheVersion();
    // Stale version → cache cleared; the file is gone.
    expect(await cacheGet('https://host/stale.onnx')).toBeNull();
    // ...and the current version is now stamped, so a second call is a no-op.
    await cachePut('https://host/fresh.onnx', makeEntry(4));
    await ensureCacheVersion();
    expect(await cacheGet('https://host/fresh.onnx')).not.toBeNull();
  });
});

describe('model cache survives reset paths (ADR-0002)', () => {
  beforeEach(async () => {
    await clearModelCache();
  });

  it('audioRepository.clear() does not touch the model cache', async () => {
    await cachePut('https://host/weights.onnx', makeEntry(9));
    // Erasing audio (the data-reset path) must leave the app-global model cache intact.
    await audioRepository.clear();
    const got = await cacheGet('https://host/weights.onnx');
    expect(got).not.toBeNull();
    expect(new Uint8Array(got!.buffer)).toEqual(new Uint8Array([9, 9, 9]));
  });
});

describe('createModelFetch', () => {
  const HOST = 'https://app/api/model';
  const URL_ = `${HOST}/org/m/resolve/main/model.onnx`;
  const file = () =>
    new Response(new Uint8Array([1, 2, 3]), {
      headers: { 'Content-Type': 'application/octet-stream' },
    });

  beforeEach(async () => {
    await clearModelCache();
  });

  it('serves the second request from IndexedDB', async () => {
    const net = vi.fn(async () => file());
    const get = createModelFetch(HOST, net);
    await (await get(URL_)).arrayBuffer();
    await vi.waitFor(async () => expect(await cacheGet(URL_)).not.toBeNull());

    const again = await get(URL_);
    expect(new Uint8Array(await again.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(again.headers.get('Content-Length')).toBe('3');
    expect(net).toHaveBeenCalledTimes(1);
  });

  it('cacheWritesSettled waits for the writes started so far', async () => {
    const get = createModelFetch(HOST, async () => file());
    await (await get(URL_)).arrayBuffer();
    await cacheWritesSettled();
    expect(await cacheGet(URL_)).not.toBeNull();
  });

  it('cacheWritesSettled never rejects when a download breaks', async () => {
    const broken = new ReadableStream({ start: (c) => c.error(new Error('offline')) });
    const get = createModelFetch(HOST, async () => new Response(broken));
    const res = await get(URL_);
    await expect(res.arrayBuffer()).rejects.toThrow();
    await expect(cacheWritesSettled()).resolves.toBeUndefined();
  });

  it('never caches a range probe', async () => {
    const get = createModelFetch(HOST, async () => file());
    await (await get(URL_, { headers: { Range: 'bytes=0-0' } })).arrayBuffer();
    await new Promise((r) => setTimeout(r, 20));
    expect(await cacheGet(URL_)).toBeNull();
  });

  it.each([
    ['an error', () => new Response('', { status: 502 })],
    ['the SPA page', () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } })],
  ])('falls back to HuggingFace when the Worker returns %s', async (_name, bad) => {
    const net = vi.fn(async (u: RequestInfo | URL) =>
      String(u).startsWith(HOST) ? bad() : file(),
    );
    const res = await createModelFetch(HOST, net)(URL_);
    expect((await res.arrayBuffer()).byteLength).toBe(3);
    expect(net.mock.calls[1][0]).toBe('https://huggingface.co/org/m/resolve/main/model.onnx');
  });
});
