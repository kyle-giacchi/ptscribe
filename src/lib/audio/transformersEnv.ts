// transformers.js setup shared by the Whisper and PII workers.
import { env } from '@huggingface/transformers';
import ortGlueUrl from 'ort-asyncify.mjs?url';
import ortWasmGzUrl from 'ort-asyncify.wasmgz?url';
import { createModelFetch } from './modelCache';

const MODEL_HOST = `${self.location.origin}/api/model`;

env.remoteHost = MODEL_HOST;
env.useBrowserCache = false; // createModelFetch owns all caching, in IndexedDB
env.allowLocalModels = false;
// Must go through env.fetch: transformers captures globalThis.fetch at import,
// so replacing the global afterwards has no effect.
env.fetch = createModelFetch(MODEL_HOST, globalThis.fetch.bind(globalThis));

let ready: Promise<void> | null = null;

/**
 * Point onnxruntime at our own copy of its runtime; call before `pipeline()`.
 * transformers otherwise loads it from jsdelivr, which the CSP blocks. The wasm
 * ships gzipped because it is over Cloudflare's 25 MiB per-asset limit.
 */
export function loadOrtRuntime(): Promise<void> {
  ready ??= (async () => {
    const res = await fetch(ortWasmGzUrl);
    if (!res.ok || !res.body) throw new Error(`Model runtime download failed (${res.status})`);
    const wasm = env.backends.onnx.wasm!;
    wasm.wasmBinary = await new Response(
      res.body.pipeThrough(new DecompressionStream('gzip')),
    ).arrayBuffer();
    wasm.wasmPaths = { mjs: ortGlueUrl };
  })().catch((err: unknown) => {
    ready = null; // let the next load retry
    throw err;
  });
  return ready;
}
