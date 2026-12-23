import { PiiModelSchema } from '@/schemas';
import type { PIISpan } from '@/lib/pii/scrubSpans';

export const PRIVACY_FILTER_MODEL = 'onnx-community/stanford-deidentifier-base-ONNX';

/** The saved choice, or the default if it is unset or no longer offered. */
export function resolvePiiModel(saved: string | undefined): string {
  return PiiModelSchema.parse(saved) ?? PRIVACY_FILTER_MODEL;
}

export type PipelineDtype = 'q8' | 'q4' | 'q4f16' | 'fp16' | 'fp32' | 'int8' | 'uint8';

type OutMsg =
  | { id: number; type: 'progress'; status: string; name?: string; loaded?: number; total?: number }
  | { id: number; type: 'result'; scrubbed: string; entityCount: number; spans: PIISpan[] }
  | { id: number; type: 'error'; error: string };

type ScrubModelResult = { scrubbed: string; entityCount: number; spans: PIISpan[] };

type PendingEntry = {
  resolve: (result: ScrubModelResult) => void;
  reject: (err: Error) => void;
  onProgress?: (msg: string) => void;
};

let _worker: Worker | null = null;
let _idCounter = 0;
const _pending = new Map<number, PendingEntry>();

/** Free the model's memory unless a scan still needs it. The files stay cached on the device. */
export function releasePIIModel(): void {
  if (_pending.size > 0) return;
  _worker?.terminate();
  _worker = null;
}

function wireWorker(w: Worker): Worker {
  w.onmessage = (e: MessageEvent<OutMsg>) => {
    const msg = e.data;
    const entry = _pending.get(msg.id);
    if (!entry) return;
    if (msg.type === 'progress') {
      if (msg.status === 'progress_total' && msg.loaded != null && msg.total) {
        const pct = Math.round((msg.loaded / msg.total) * 100);
        entry.onProgress?.(pct < 100 ? `Loading model (${pct}%)` : 'Loading model…');
      } else if (msg.status === 'initiate') {
        entry.onProgress?.('Preparing model…');
      } else if (msg.status === 'ready') {
        entry.onProgress?.('Running scan…');
      }
    } else if (msg.type === 'result') {
      _pending.delete(msg.id);
      entry.resolve({ scrubbed: msg.scrubbed, entityCount: msg.entityCount, spans: msg.spans });
    } else if (msg.type === 'error') {
      _pending.delete(msg.id);
      entry.reject(new Error(msg.error));
    }
  };
  w.onerror = (e) => {
    for (const [id, entry] of _pending) {
      entry.reject(new Error(e.message || 'Worker crashed'));
      _pending.delete(id);
    }
    if (w === _worker) _worker = null;
  };
  return w;
}

function getWorker(): Worker {
  if (_worker) return _worker;
  _worker = wireWorker(
    new Worker(new URL('../../../lib/pii/privacyFilter.worker.ts', import.meta.url), {
      type: 'module',
    }),
  );
  return _worker;
}

export async function scrubPII(
  text: string,
  onProgress?: (msg: string) => void,
  model = PRIVACY_FILTER_MODEL,
  dtype: PipelineDtype = 'q8',
): Promise<ScrubModelResult> {
  const worker = getWorker();
  const id = ++_idCounter;
  return new Promise((resolve, reject) => {
    _pending.set(id, { resolve, reject, onProgress });
    worker.postMessage({ id, type: 'scrub', text, model, dtype });
  });
}
