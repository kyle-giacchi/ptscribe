import { API_FAILURES, type AiErrorKind, type ApiFailureCode } from './failures';

export type { AiErrorKind };

export type AiProvider = 'anthropic' | 'nova' | 'openai' | 'google' | 'local' | 'network';

interface AiCallErrorInit {
  kind: AiErrorKind;
  provider: AiProvider;
  status?: number;
  attemptsMade: number;
  rawDetail?: string;
  message: string;
}

export class AiCallError extends Error {
  readonly kind: AiErrorKind;
  readonly provider: AiProvider;
  readonly status?: number;
  readonly attemptsMade: number;
  readonly rawDetail?: string;

  constructor(init: AiCallErrorInit) {
    super(init.message);
    this.name = 'AiCallError';
    this.kind = init.kind;
    this.provider = init.provider;
    this.status = init.status;
    this.attemptsMade = init.attemptsMade;
    this.rawDetail = init.rawDetail;
  }
}

export function classifyResponse(res: Response, _provider: AiProvider): AiErrorKind {
  if (res.status === 429) return 'rate_limit';
  if (res.status === 401 || res.status === 403) return 'auth';
  return 'network';
}

/** The Worker's body `code` wins over the status (BYOK 401/429 collide with auth and
 *  rate limit); fall back to status when there is no code we know. */
export function classifyError(code: string | undefined, res: Response): AiErrorKind {
  if (code && Object.hasOwn(API_FAILURES, code)) return API_FAILURES[code as ApiFailureCode].kind;
  return classifyResponse(res, 'anthropic');
}

interface FriendlyAiError {
  title: string;
  description: string;
  action: 'retry' | 'wait' | 'refresh' | 'shorten' | 'check_network' | 'open_settings' | 'signin';
  actionLabel: string;
}

const PROVIDER_NAMES: Record<AiProvider, string> = {
  anthropic: 'Anthropic',
  nova: 'Cloudflare Nova',
  openai: 'OpenAI',
  google: 'Google',
  local: 'your local model',
  network: 'your in-network model',
};

export function friendlyAiError(err: AiCallError): FriendlyAiError {
  const name = PROVIDER_NAMES[err.provider];
  switch (err.kind) {
    case 'network':
      return {
        title: `Couldn't reach ${name}`,
        description: 'Check your internet connection. We tried 4 times over about 40 seconds.',
        action: 'check_network',
        actionLabel: 'Try again',
      };
    case 'rate_limit':
      return {
        title: `${name} is rate-limiting us`,
        description: 'Too many requests in a short window. Please wait a minute and try again.',
        action: 'wait',
        actionLabel: 'Try again',
      };
    case 'auth':
      return {
        title: 'Authentication failed',
        description: 'Your session may have expired. Refresh the page and try again.',
        action: 'refresh',
        actionLabel: 'Refresh page',
      };
    case 'empty':
      if (err.provider === 'nova') {
        return {
          title: 'No speech found in the recording',
          description: 'Cloud transcription heard no words. Play the audio back to check it.',
          action: 'retry',
          actionLabel: 'Try again',
        };
      }
      return {
        title: `${name} returned an empty result`,
        description:
          'The model gave us no usable text. Try again, or use a longer or more detailed transcript.',
        action: 'shorten',
        actionLabel: 'Try again',
      };
    case 'timeout':
      return {
        title: 'Request timed out',
        description:
          'The request took longer than expected and was canceled. Try again, optionally with a shorter transcript.',
        action: 'retry',
        actionLabel: 'Try again',
      };
    case 'no_key':
      return {
        title: `No ${name} API key set`,
        description:
          'Add your provider API key in Settings → AI & privacy to generate notes. The account also needs billing or credits enabled.',
        action: 'open_settings',
        actionLabel: 'Open Settings',
      };
    case 'key_rejected':
      return {
        title: `${name} rejected your API key`,
        description:
          'The stored key was refused. Re-paste a valid key in Settings, and confirm the provider account has billing/credits enabled.',
        action: 'open_settings',
        actionLabel: 'Open Settings',
      };
    case 'provider_limited':
      return {
        title: `${name} rate-limited the request`,
        description:
          'Your provider account is rate-limited or out of credit. Wait a moment and try again, or check your provider billing.',
        action: 'wait',
        actionLabel: 'Try again',
      };
    case 'signin_required':
      return {
        title: 'Sign in to generate notes',
        description:
          'Note generation with your own provider key requires an account. Sign in and try again.',
        action: 'signin',
        actionLabel: 'Sign in',
      };
    case 'service_unavailable':
      return {
        title: 'Service temporarily unavailable',
        description: "We're having a server-side issue. Please wait a moment and try again.",
        action: 'wait',
        actionLabel: 'Try again',
      };
    case 'demo_disabled':
      return {
        title: 'Disabled in demo mode',
        description: 'Cloud transcription is turned off in this demo. Try the on-device option.',
        action: 'retry',
        actionLabel: 'OK',
      };
    case 'payload_too_large':
      return err.provider === 'nova'
        ? {
            title: 'Recording is too large',
            description:
              'This audio is over the size limit for cloud transcription. Use a shorter recording.',
            action: 'shorten',
            actionLabel: 'Try again',
          }
        : {
            title: 'Transcript is too long',
            description:
              'This transcript is over the size limit for note generation. Shorten it, then try again.',
            action: 'shorten',
            actionLabel: 'Try again',
          };
    case 'output_truncated':
      return {
        title: 'The note was cut off',
        description: `The reply from ${name} hit its length limit before the note was complete. Shorten the transcript or use a template with fewer sections.`,
        action: 'shorten',
        actionLabel: 'Try again',
      };
    case 'unreachable':
      return {
        title: `Couldn't reach ${name}`,
        description:
          'The server did not respond. Check that it is running, that it allows requests from this site (CORS), and — for a server on your network — that it is reachable over HTTPS.',
        action: 'open_settings',
        actionLabel: 'Open Settings',
      };
    case 'model_missing':
      return {
        title: 'Model not found on that server',
        description:
          'The server answered but does not have the model you selected. Re-run "Test connection" in Settings and pick a model it actually serves.',
        action: 'open_settings',
        actionLabel: 'Open Settings',
      };
  }
}
