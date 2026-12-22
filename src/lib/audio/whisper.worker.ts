import { pipeline } from '@huggingface/transformers';
import { loadOrtRuntime } from './transformersEnv';

// ── Worker message types ─────────────────────────────────────────────────────

type InMsg =
  | { id: number; type: 'transcribe'; audio: Float32Array; model: string }
  | { id: number; type: 'preload'; model: string };

type OutMsg =
  | { id: number; type: 'progress'; status: string; name?: string; loaded?: number; total?: number }
  | { id: number; type: 'result'; text: string }
  | { id: number; type: 'error'; error: string }
  | { id: number; type: 'backend'; device: 'webgpu' | 'wasm' };

const post = (msg: OutMsg) => (self as unknown as Worker).postMessage(msg);

let currentPipeline: Awaited<ReturnType<typeof pipeline>> | null = null;
let currentModel = '';
// Serialises concurrent pipeline() calls — onmessage is async so two messages
// arriving before the first await resolves would both enter the load block and
// download the model twice. All callers await this promise before proceeding.
let pipelineLoadPromise: Promise<Awaited<ReturnType<typeof pipeline>>> | null = null;

/** Browsers can expose `navigator.gpu` with no usable GPU; only an adapter proves one. */
async function hasGpuAdapter(): Promise<boolean> {
  const gpu = (navigator as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  try {
    return Boolean(await gpu?.requestAdapter());
  } catch {
    return false;
  }
}

async function getPipeline(
  model: string,
  progressId: number,
): Promise<Awaited<ReturnType<typeof pipeline>>> {
  if (currentPipeline && currentModel === model) return currentPipeline;
  // If a load is already in progress for the same model, wait for it.
  if (pipelineLoadPromise) return pipelineLoadPromise;

  const progress_callback = (p: {
    status: string;
    name?: string;
    loaded?: number;
    total?: number;
  }) => post({ id: progressId, type: 'progress', ...p });
  // onnxruntime-web 1.25.1 has a bug where the 'extended' graph optimizer
  // incorrectly applies TransposeDQWeightsForMatMulNBits to non-4-bit models
  // and crashes because the required scale tensor is absent. 'basic' skips it.
  const session_options = { graphOptimizationLevel: 'basic' as const };

  pipelineLoadPromise = (async () => {
    await loadOrtRuntime();
    // WebGPU-capable devices get a WebGPU attempt first. Left unset, dtype defaults to fp32 on webgpu
    // vs. q8 (quantized) on wasm — transformers.js only has a wasm entry in its
    // device→dtype default map — which conveniently sidesteps the quantized-op
    // immaturity some WebGPU execution providers have; see plan README.
    let device: 'webgpu' | 'wasm' = 'wasm';
    let pipe: Awaited<ReturnType<typeof pipeline>> | null = null;
    // Checked first because a failed WebGPU attempt can break the WASM fallback too.
    if (await hasGpuAdapter()) {
      try {
        pipe = await pipeline('automatic-speech-recognition', model, {
          device: 'webgpu',
          session_options,
          progress_callback,
        });
        device = 'webgpu';
      } catch {
        pipe = null;
      }
    }
    if (!pipe) {
      pipe = await pipeline('automatic-speech-recognition', model, {
        device: 'wasm',
        session_options,
        progress_callback,
      });
      device = 'wasm';
    }

    if (import.meta.env.DEV) post({ id: progressId, type: 'backend', device });

    currentPipeline = pipe;
    currentModel = model;
    pipelineLoadPromise = null;
    return pipe;
  })().catch((err: unknown) => {
    pipelineLoadPromise = null;
    throw err;
  });

  return pipelineLoadPromise;
}

self.onmessage = async (e: MessageEvent<InMsg>) => {
  const msg = e.data;
  const { id, model } = msg;

  try {
    const pipe = await getPipeline(model, id);

    if (msg.type === 'preload') {
      post({ id, type: 'result', text: '' });
      return;
    }

    const audio = msg.audio;
    type ASROutput = { text: string } | Array<{ text: string }>;
    const raw = await (
      pipe as unknown as (audio: Float32Array, opts: object) => Promise<ASROutput>
    )(audio, {
      sampling_rate: 16000,
      chunk_length_s: 30,
      stride_length_s: 5,
    });

    const text = Array.isArray(raw) ? raw.map((r) => r.text).join(' ') : raw.text;
    post({ id, type: 'result', text: text.trim() });
  } catch (err) {
    post({ id, type: 'error', error: (err as Error).message ?? 'Unknown worker error' });
  }
};
