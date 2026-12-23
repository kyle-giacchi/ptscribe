import { pipeline } from '@huggingface/transformers';
import { cacheWritesSettled } from './modelCache';
import { splitAtQuiet } from './splitAtQuiet';
import { loadOrtRuntime } from './transformersEnv';

// ── Worker message types ─────────────────────────────────────────────────────

type InMsg =
  | { id: number; type: 'transcribe'; audio: Float32Array; model: string }
  | { id: number; type: 'preload'; model: string };

type OutMsg =
  | { id: number; type: 'progress'; status: string; name?: string; loaded?: number; total?: number }
  | { id: number; type: 'result'; text: string }
  | { id: number; type: 'error'; error: string };

const post = (msg: OutMsg) => (self as unknown as Worker).postMessage(msg);

let currentPipeline: Awaited<ReturnType<typeof pipeline>> | null = null;
let currentModel = '';
// Serialises concurrent pipeline() calls — onmessage is async so two messages
// arriving before the first await resolves would both enter the load block and
// download the model twice. All callers await this promise before proceeding.
let pipelineLoadPromise: Promise<Awaited<ReturnType<typeof pipeline>>> | null = null;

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
    // CPU on purpose: it beat WebGPU about 2x in our benchmark, with a quarter of the download.
    const pipe = await pipeline('automatic-speech-recognition', model, {
      device: 'wasm',
      session_options,
      progress_callback,
    });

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
      // The caller may terminate this worker on the result, which would cut off the cache write.
      await cacheWritesSettled();
      post({ id, type: 'result', text: '' });
      return;
    }

    type ASROutput = Array<{ text: string }>;
    const raw = await (
      pipe as unknown as (audio: Float32Array[], opts: object) => Promise<ASROutput>
    )(splitAtQuiet(msg.audio, 16000), { sampling_rate: 16000 });

    const text = raw.map((r) => r.text.trim()).join(' ');
    post({ id, type: 'result', text: text.trim() });
  } catch (err) {
    post({ id, type: 'error', error: (err as Error).message ?? 'Unknown worker error' });
  }
};
