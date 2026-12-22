/**
 * What each Worker `{ code }` error means, read by both sides: the Worker takes
 * `retry`, the client takes `kind`. No imports, so the Worker can bundle it.
 */

export const AI_ERROR_KINDS = [
  'network', // offline, fetch TypeError, retries exhausted with no Worker code
  'rate_limit',
  'auth',
  'empty', // nothing usable came back (or nothing audible went in)
  'timeout', // our internal timeout or the upstream's, NOT a user cancel
  // BYOK generation (ADR-0009/0010)
  'no_key', // no provider key stored for the active provider
  'key_rejected', // the user's provider rejected their key
  'provider_limited', // the user's provider rate-limited / out of credit
  'signin_required',
  'service_unavailable', // the server or its upstream failed; not the user's connection
  'demo_disabled',
  'payload_too_large', // transcript (generate) or audio (transcribe)
  'output_truncated', // hit the output-token cap; retrying would pay for the same cut
  // Self-hosted generation (ADR-0011): direct browser → endpoint fetch, no Worker.
  'unreachable', // server down, CORS, mixed content, or private-network block
  'model_missing', // the server is up but doesn't have the configured model
] as const;

export type AiErrorKind = (typeof AI_ERROR_KINDS)[number];

/** `retry`: only transient upstream and rate-limit failures are worth another attempt. */
export const API_FAILURES = {
  METHOD_NOT_ALLOWED: { kind: 'service_unavailable', retry: false },
  FORBIDDEN: { kind: 'auth', retry: false },
  UNAUTHORIZED: { kind: 'auth', retry: false },
  RATE_LIMITED: { kind: 'rate_limit', retry: true },
  NOT_FOUND: { kind: 'service_unavailable', retry: false },
  MODEL_NOT_ALLOWED: { kind: 'service_unavailable', retry: false },
  PAYLOAD_TOO_LARGE: { kind: 'payload_too_large', retry: false },
  INVALID_AUDIO: { kind: 'service_unavailable', retry: false },
  EMPTY_AUDIO: { kind: 'empty', retry: false },
  INVALID_JSON: { kind: 'service_unavailable', retry: false },
  NOT_OBJECT: { kind: 'service_unavailable', retry: false },
  MISSING_FIELDS: { kind: 'service_unavailable', retry: false },
  MISSING_API_KEY: { kind: 'service_unavailable', retry: false },
  EMPTY_TEXT: { kind: 'empty', retry: false },
  DEMO_DISABLED: { kind: 'demo_disabled', retry: false },
  UPSTREAM_FAILED: { kind: 'service_unavailable', retry: true },
  UPSTREAM_TIMEOUT: { kind: 'timeout', retry: true },
  GENERATION_TIMEOUT: { kind: 'timeout', retry: false },
  OUTPUT_TRUNCATED: { kind: 'output_truncated', retry: false },
  SIGNIN_REQUIRED: { kind: 'signin_required', retry: false },
  INVALID_PROVIDER: { kind: 'service_unavailable', retry: false },
  NO_KEY: { kind: 'no_key', retry: false },
  KEY_REJECTED: { kind: 'key_rejected', retry: false },
  PROVIDER_LIMITED: { kind: 'provider_limited', retry: true },
  PROVIDER_UNREACHABLE: { kind: 'service_unavailable', retry: true },
  KEY_ENC_UNAVAILABLE: { kind: 'service_unavailable', retry: false },
} as const satisfies Record<string, { kind: AiErrorKind; retry: boolean }>;

export type ApiFailureCode = keyof typeof API_FAILURES;
