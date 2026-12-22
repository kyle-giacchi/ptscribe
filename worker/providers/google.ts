// worker/providers/google.ts
//
// Google Gemini generateContent adapter. System prompt rides as
// `systemInstruction`; the key is a query param. No ephemeral cache flag for v1,
// so `cacheSystem` is a no-op.

import type {
  BuildRequestInput,
  ProviderAdapter,
  ProviderModelDescriptor,
  ProviderRequest,
} from './types';
import { composeSystem, DEFAULT_MAX_OUTPUT_TOKENS, mapValidateStatus } from './shared';

// MODEL CATALOG — stable models per Google's docs, 2026-12-22, ordered
// recommended-first. Retiring an id? Map it in providerCatalog's RETIRED_MODELS.
const MODELS: ProviderModelDescriptor[] = [
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash (recommended)' },
  { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash' },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (fastest)' },
];

const BASE = 'https://generativelanguage.googleapis.com/v1beta';

function buildRequest(input: BuildRequestInput): ProviderRequest {
  const finalSystem = composeSystem(input.system, input.modifierBlock);
  return {
    // Key goes in the query string (Gemini's documented auth for the REST API).
    url: `${BASE}/models/${encodeURIComponent(input.model)}:generateContent?key=${encodeURIComponent(input.apiKey)}`,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: finalSystem }] },
      contents: [{ role: 'user', parts: [{ text: input.user }] }],
      generationConfig: {
        maxOutputTokens: input.maxTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
        // No temperature: Google deprecated sampling parameters for these models.
      },
    }),
  };
}

function extractText(json: unknown): string {
  const data = json as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
  };
  return (data.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('');
}

function isTruncated(json: unknown): boolean {
  const data = json as { candidates?: { finishReason?: string }[] };
  return data.candidates?.[0]?.finishReason === 'MAX_TOKENS';
}

export const googleAdapter: ProviderAdapter = {
  id: 'google',
  label: 'Google',
  models: MODELS,
  modelAllowlist: new Set(MODELS.map((m) => m.id)),
  consoleUrl: 'https://aistudio.google.com/app/apikey',
  keyHint: 'AIza…',
  buildRequest,
  extractText,
  isTruncated,
  // Gemini's key is a query param, not a header — probeValidate's header path
  // doesn't apply, so call the models-list endpoint directly.
  validateKey: async (apiKey) => {
    try {
      const res = await fetch(`${BASE}/models?key=${encodeURIComponent(apiKey)}`, {
        method: 'GET',
        signal: AbortSignal.timeout(10_000),
      });
      return mapValidateStatus(res.status);
    } catch {
      return { ok: false, reason: 'network_error' };
    }
  },
};
