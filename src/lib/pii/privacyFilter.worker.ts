import { pipeline } from '@huggingface/transformers';
import { loadOrtRuntime } from '@/lib/audio/transformersEnv';
import { chunkText, tokensToSpans, type NerToken } from './nerSpans';
import { applySpans, type PIISpan } from './scrubSpans';

// ── Worker message types ─────────────────────────────────────────────────────

type PipelineDtype = 'q8' | 'q4' | 'q4f16' | 'fp16' | 'fp32' | 'int8' | 'uint8';

type InMsg = { id: number; type: 'scrub'; text: string; model: string; dtype?: PipelineDtype };

type OutMsg =
  | { id: number; type: 'progress'; status: string; name?: string; loaded?: number; total?: number }
  | { id: number; type: 'result'; scrubbed: string; entityCount: number; spans: PIISpan[] }
  | { id: number; type: 'error'; error: string };

const post = (msg: OutMsg) => (self as unknown as Worker).postMessage(msg);

// BERT's limit, which both models share.
const MAX_TOKENS = 512;

type NerPipeline = {
  (text: string, opts: object): Promise<NerToken[]>;
  tokenizer: { encode(text: string): number[] };
};

let currentPipeline: Awaited<ReturnType<typeof pipeline>> | null = null;
let currentModel = '';
let currentDtype = '';

// Includes the ~110 MB download, so allow for slow clinic Wi-Fi and phones.
const PIPELINE_LOAD_TIMEOUT_MS = 5 * 60_000;

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(label)), ms);
    p.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

self.onmessage = async (e: MessageEvent<InMsg>) => {
  const msg = e.data;
  const { id, model } = msg;
  const dtype = msg.dtype ?? 'q8';

  try {
    if (!currentPipeline || currentModel !== model || currentDtype !== dtype) {
      currentPipeline = null;
      currentModel = '';
      currentDtype = '';
      await loadOrtRuntime();
      currentPipeline = await withTimeout(
        pipeline('token-classification', model, {
          device: 'wasm',
          dtype,
          session_options: { graphOptimizationLevel: 'basic' },
          progress_callback: (p: {
            status: string;
            name?: string;
            loaded?: number;
            total?: number;
          }) => {
            post({ id, type: 'progress', ...p });
          },
        }),
        PIPELINE_LOAD_TIMEOUT_MS,
        'Privacy model load timed out — check network and try again',
      );
      currentModel = model;
      currentDtype = dtype;
    }

    const ner = currentPipeline as unknown as NerPipeline;
    const fits = (chunk: string) => ner.tokenizer.encode(chunk).length <= MAX_TOKENS;
    const spans: PIISpan[] = [];
    for (const { text, offset } of chunkText(msg.text, fits)) {
      if (!text.trim()) continue;
      const tokens = await ner(text, { ignore_labels: [] });
      for (const s of tokensToSpans(text, tokens)) {
        spans.push({ ...s, start: s.start + offset, end: s.end + offset });
      }
    }
    const { scrubbed, entityCount } = applySpans(msg.text, spans);
    post({ id, type: 'result', scrubbed, entityCount, spans });
  } catch (err) {
    post({ id, type: 'error', error: (err as Error).message ?? 'Unknown worker error' });
  }
};
