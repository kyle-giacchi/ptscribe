import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Check, Cpu, Database, Globe, Mic, X } from 'lucide-react';
import { Eyebrow, PtButton, SurfaceCard } from '@/components/design';
import { useSettings } from '@/contexts/SettingsProvider';
import { isDemoMode, DEMO_SESSION_ID } from '@/lib/demoMode';
import { whisperLoader, LOCAL_WHISPER_DEFAULT_MODEL } from '@/services/ai/client/localWhisper';

// ── Types ─────────────────────────────────────────────────────────────────────

type CheckId = 'browser' | 'mic' | 'whisper' | 'storage';
type CheckStatus = 'pending' | 'active' | 'pass' | 'warn' | 'fail';

interface CheckResult {
  status: CheckStatus;
  detail: string;
  fix?: { label: string; onClick: () => void };
}

type GateState = Record<CheckId, CheckResult>;

const CHECK_ORDER: CheckId[] = ['browser', 'mic', 'whisper', 'storage'];

const MODEL_LABEL = LOCAL_WHISPER_DEFAULT_MODEL.replace(/^.*\//, ''); // "whisper-tiny.en"

const META: Record<CheckId, { title: string; icon: ReactNode }> = {
  browser: { title: 'Browser compatibility', icon: <Globe size={20} strokeWidth={1.8} /> },
  mic: { title: 'Microphone', icon: <Mic size={20} strokeWidth={1.8} /> },
  whisper: { title: 'Local audio processing', icon: <Cpu size={20} strokeWidth={1.8} /> },
  storage: { title: 'Storage', icon: <Database size={20} strokeWidth={1.8} /> },
};

const STATUS_LABEL: Record<CheckStatus, string> = {
  pending: 'queued',
  active: 'checking…',
  pass: 'ready',
  warn: 'warning',
  fail: 'blocked',
};

// ── Formatting helpers ──────────────────────────────────────────────────────────

const MB = 1024 * 1024;
const GB = 1024 * 1024 * 1024;

function fmtMb(bytes: number): string {
  return `${Math.round(bytes / MB)} MB`;
}

// Rendering engines the local Whisper + MediaRecorder pipeline is tested against.
// Firefox is included — it passes feature detection and works in practice.
type BrowserFamily = 'chromium' | 'firefox' | 'webkit' | 'unknown';
const TESTED_FAMILIES: ReadonlySet<BrowserFamily> = new Set(['chromium', 'firefox']);

interface BrowserInfo {
  name: string;
  version: string;
  family: BrowserFamily;
}

/**
 * Identify the browser name, major version, and engine family.
 *
 * Detection is order-sensitive: Edge, Opera, and Brave all carry a `Chrome/`
 * token in their UA, so the more specific signals must be tested first.
 * `String.match` returns the *leftmost* hit, not the first alternation branch,
 * so a single alternation regex would mislabel Edge/Opera as Chrome.
 */
async function detectBrowser(): Promise<BrowserInfo> {
  const ua = navigator.userAgent;

  // Brave deliberately reports Chromium brands and no Brave token — the only
  // reliable signal is this async probe.
  const braveApi = (navigator as { brave?: { isBrave?: () => Promise<boolean> } }).brave;
  let isBrave = false;
  try {
    isBrave = (await braveApi?.isBrave?.()) ?? false;
  } catch {
    // Probe threw — treat as non-Brave (isBrave stays false).
  }
  if (isBrave) {
    return { name: 'Brave', version: ua.match(/Chrome\/(\d+)/)?.[1] ?? '', family: 'chromium' };
  }

  let m: RegExpMatchArray | null;
  if ((m = ua.match(/Edg\/(\d+)/))) return { name: 'Edge', version: m[1], family: 'chromium' };
  if ((m = ua.match(/OPR\/(\d+)/))) return { name: 'Opera', version: m[1], family: 'chromium' };
  if ((m = ua.match(/Firefox\/(\d+)/)))
    return { name: 'Firefox', version: m[1], family: 'firefox' };
  if ((m = ua.match(/Chrome\/(\d+)/))) return { name: 'Chrome', version: m[1], family: 'chromium' };
  // Safari keeps its real version in `Version/x`; the `Safari/` token is the
  // WebKit build number (e.g. 605), not the Safari release.
  if (/Safari\//.test(ua)) {
    return { name: 'Safari', version: ua.match(/Version\/(\d+)/)?.[1] ?? '', family: 'webkit' };
  }
  return { name: 'Browser', version: '', family: 'unknown' };
}

function browserLabel(info: BrowserInfo): string {
  return info.version ? `${info.name} ${info.version}` : info.name;
}

// ── Mic waveform ───────────────────────────────────────────────────────────────

const BAR_COUNT = 28;

function MicWaveform({ bars }: { bars: number[] }) {
  return (
    <div
      aria-hidden
      style={{
        display: 'flex',
        alignItems: 'flex-end',
        gap: 2,
        height: 18,
        marginTop: 5,
      }}
    >
      {Array.from({ length: BAR_COUNT }, (_, i) => {
        const v = bars[i] ?? 0;
        return (
          <div
            key={i}
            style={{
              width: 3,
              height: `${Math.max(8, v * 100)}%`,
              background: 'var(--color-pt-accent)',
              borderRadius: 2,
              opacity: 0.55 + v * 0.45,
              transition: 'height 80ms linear',
            }}
          />
        );
      })}
    </div>
  );
}

// ── Status pip ──────────────────────────────────────────────────────────────────

function Pip({ status }: { status: CheckStatus }) {
  const base: React.CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 20,
    height: 20,
    borderRadius: '50%',
    fontSize: 'var(--text-xs)',
    fontWeight: 700,
    flexShrink: 0,
  };

  if (status === 'active') {
    return (
      <span
        aria-hidden
        style={{
          ...base,
          background: 'var(--color-pt-surface-alt)',
          border: '1px solid var(--color-pt-accent)',
        }}
      >
        <span
          className="animate-spin"
          style={{
            width: 10,
            height: 10,
            borderRadius: '50%',
            border: '1.6px solid var(--color-pt-accent)',
            borderTopColor: 'transparent',
          }}
        />
      </span>
    );
  }
  if (status === 'pass') {
    return (
      <span
        style={{ ...base, background: 'var(--color-pt-accent-deep)', color: '#fff' }}
        aria-hidden
      >
        <Check size={12} strokeWidth={3} />
      </span>
    );
  }
  if (status === 'warn') {
    return (
      <span
        style={{
          ...base,
          background: 'color-mix(in oklab, var(--color-pt-amber) 20%, var(--color-pt-surface))',
          color: 'var(--color-pt-amber)',
          border: '1px solid color-mix(in oklab, var(--color-pt-amber) 50%, transparent)',
        }}
        aria-hidden
      >
        !
      </span>
    );
  }
  if (status === 'fail') {
    return (
      <span style={{ ...base, background: 'var(--color-pt-red)', color: '#fff' }} aria-hidden>
        <X size={12} strokeWidth={3} />
      </span>
    );
  }
  // pending
  return (
    <span
      aria-hidden
      style={{ ...base, background: 'transparent', border: '1px solid var(--color-pt-border)' }}
    />
  );
}

// ── Check row ─────────────────────────────────────────────────────────────────

function CheckRow({
  id,
  result,
  last,
  extra,
}: {
  id: CheckId;
  result: CheckResult;
  last: boolean;
  extra?: ReactNode;
}) {
  const { status, detail, fix } = result;
  const pending = status === 'pending';
  return (
    <li
      aria-live={status === 'active' ? 'polite' : undefined}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '14px 18px',
        borderBottom: last ? 'none' : '1px solid var(--color-pt-border)',
        background: status === 'active' ? 'var(--color-pt-surface-alt)' : 'transparent',
      }}
    >
      <span
        style={{
          color: pending ? 'var(--color-pt-text-3)' : 'var(--color-pt-text-2)',
          display: 'flex',
        }}
        aria-hidden
      >
        {META[id].icon}
      </span>
      <div style={{ flex: 1, display: 'grid', gap: 1, minWidth: 0 }}>
        <span
          style={{
            fontSize: 'var(--text-base)',
            fontWeight: status === 'active' || status === 'pass' ? 600 : 500,
            color: pending ? 'var(--color-pt-text-3)' : 'var(--color-pt-text)',
          }}
        >
          {META[id].title}
        </span>
        {detail && (
          <span style={{ fontSize: 'var(--text-xs)', color: 'var(--color-pt-text-3)' }}>
            {detail}
          </span>
        )}
        {extra}
        {fix && (
          <button
            onClick={fix.onClick}
            style={{
              justifySelf: 'start',
              marginTop: 4,
              fontSize: 'var(--text-xs)',
              fontWeight: 600,
              color: 'var(--color-pt-accent-fg)',
              background: 'none',
              border: 'none',
              padding: 0,
              cursor: 'pointer',
            }}
          >
            {fix.label}
          </button>
        )}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span
          style={{
            fontSize: 'var(--text-2xs)',
            letterSpacing: '0.06em',
            textTransform: 'uppercase',
            color: 'var(--color-pt-text-3)',
          }}
        >
          {STATUS_LABEL[status]}
        </span>
        <Pip status={status} />
      </div>
    </li>
  );
}

// ── Page ────────────────────────────────────────────────────────────────────────

const INITIAL: GateState = {
  browser: { status: 'pending', detail: '' },
  mic: { status: 'pending', detail: '' },
  whisper: { status: 'pending', detail: '' },
  storage: { status: 'pending', detail: '' },
};

export function CheckingRequirements() {
  const navigate = useNavigate();
  const { updateFirstRun } = useSettings();
  const [params] = useSearchParams();
  const demo = isDemoMode();

  const [state, setState] = useState<GateState>(INITIAL);
  const [micBars, setMicBars] = useState<number[]>([]);
  // Don't auto-advance if the user signals intent to stay by hovering Cancel.
  const cancelHoveredRef = useRef(false);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micAudioCtxRef = useRef<AudioContext | null>(null);
  const micAnimRef = useRef<number>(0);
  // Bumped on every release, so an attempt still waiting on the prompt gives up.
  const micAttemptRef = useRef(0);

  const releaseMic = useCallback(() => {
    micAttemptRef.current += 1;
    cancelAnimationFrame(micAnimRef.current);
    micStreamRef.current?.getTracks().forEach((t) => t.stop());
    void micAudioCtxRef.current?.close();
    micStreamRef.current = null;
    micAudioCtxRef.current = null;
  }, []);

  const update = useCallback((id: CheckId, patch: Partial<CheckResult>) => {
    setState((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
  }, []);

  // ── Individual checks ──────────────────────────────────────────────────────
  const runMicCheck = useCallback(async () => {
    async function attempt(): Promise<void> {
      // Clean up any prior attempt before starting fresh.
      releaseMic();
      const attemptId = micAttemptRef.current;
      const abandoned = () => micAttemptRef.current !== attemptId;
      setMicBars([]);

      update('mic', { status: 'active', detail: 'Requesting access…', fix: undefined });
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        // The permission prompt can outlive the page: release the mic at once.
        if (abandoned()) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        micStreamRef.current = stream;

        const track = stream.getAudioTracks()[0];
        const s = track?.getSettings?.() ?? {};
        const label = track?.label?.trim() || 'Default microphone';
        const sr = s.sampleRate ? `${Math.round(s.sampleRate / 1000)} kHz` : '';
        const ch = s.channelCount === 1 ? 'mono' : s.channelCount === 2 ? 'stereo' : '';
        const detail = [label, [sr, ch].filter(Boolean).join(' ')].filter(Boolean).join(' · ');

        const ctx = new AudioContext();
        micAudioCtxRef.current = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 64;
        source.connect(analyser);
        const freq = new Uint8Array(analyser.frequencyBinCount);

        let hadSound = false;

        function tick() {
          analyser.getByteFrequencyData(freq);
          const bars = Array.from(freq).map((v) => v / 255);
          setMicBars(bars.slice(0, BAR_COUNT));
          const peak = Math.max(...bars);
          if (!hadSound && peak > 0.05) {
            hadSound = true;
            update('mic', { status: 'pass', detail });
          }
          micAnimRef.current = requestAnimationFrame(tick);
        }

        // Wait briefly then classify pass/warn before starting the animation loop.
        await new Promise<void>((r) => setTimeout(r, 400));
        if (abandoned()) return;
        analyser.getByteFrequencyData(freq);
        const peak = Math.max(...Array.from(freq).map((v) => v / 255));
        if (peak > 0.05) {
          hadSound = true;
          update('mic', { status: 'pass', detail });
        } else {
          update('mic', {
            status: 'warn',
            detail: `${detail} · speak to confirm mic is active`,
          });
        }
        tick();
      } catch {
        if (abandoned()) return;
        update('mic', {
          status: 'fail',
          detail: 'Permission denied — allow the mic in your browser to record',
          fix: { label: 'Request access again', onClick: () => void attempt() },
        });
      }
    }
    await attempt();
  }, [update, releaseMic]);

  const runWhisperCheck = useCallback(() => {
    function attempt(): void {
      update('whisper', {
        status: 'active',
        detail: 'Preparing on-device model…',
        fix: undefined,
      });
      const unsub = whisperLoader.onProgress((p) => {
        if (p.phase === 'downloading') {
          const mb =
            p.loadedBytes != null && p.totalBytes != null
              ? ` (${fmtMb(p.loadedBytes)}/${fmtMb(p.totalBytes)})`
              : '';
          update('whisper', {
            status: 'active',
            detail: `Downloading ${MODEL_LABEL} · ${p.pct ?? 0}%${mb}`,
          });
        } else if (p.phase === 'loading') {
          update('whisper', { status: 'active', detail: `Loading ${MODEL_LABEL}…` });
        }
      });
      whisperLoader
        .ensureReady()
        .then(() =>
          update('whisper', { status: 'pass', detail: `${MODEL_LABEL} loaded · runs on-device` }),
        )
        .catch(() =>
          update('whisper', {
            status: 'fail',
            detail: "Couldn't load the model — check your connection",
            fix: {
              label: 'Retry download',
              onClick: () => {
                whisperLoader.reset();
                attempt();
              },
            },
          }),
        )
        .finally(() => unsub());
    }
    attempt();
  }, [update]);

  // Kick off every check on mount. The model download starts immediately here
  // even though it reads as a later step in the list.
  useEffect(() => {
    void runBrowserCheck(update);
    void runStorageCheck(update);
    void runMicCheck();
    runWhisperCheck();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Release mic resources when navigating away or unmounting.
  useEffect(() => releaseMic, [releaseMic]);

  const allPass = CHECK_ORDER.every((id) => state[id].status === 'pass');

  const finishGate = useCallback(
    (target: string) => {
      // Stop mic stream before navigating so it doesn't stay open in the background.
      releaseMic();
      updateFirstRun({ setupCheckDoneAt: Date.now() });
      navigate(target, { replace: true });
    },
    [navigate, updateFirstRun, releaseMic],
  );

  const continueTarget = params.get('return') ?? (demo ? `/sessions/${DEMO_SESSION_ID}` : '/today');

  // Gentle auto-advance once everything is green (unless the user hovers Cancel).
  useEffect(() => {
    if (!allPass || cancelHoveredRef.current) return;
    const t = setTimeout(() => finishGate(continueTarget), 800);
    return () => clearTimeout(t);
  }, [allPass, continueTarget, finishGate]);

  return (
    <div style={{ minHeight: '100dvh', background: 'var(--color-pt-landing-bg)' }}>
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: '12px 22px',
          background: 'var(--color-pt-surface)',
          borderBottom: '1px solid var(--color-pt-border)',
        }}
      >
        <div
          style={{
            width: 26,
            height: 26,
            borderRadius: 7,
            background: 'var(--color-pt-accent-deep)',
            color: '#fff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontWeight: 700,
            fontSize: 'var(--text-base)',
          }}
        >
          P
        </div>
        <span
          style={{ fontWeight: 600, fontSize: 'var(--text-md)', color: 'var(--color-pt-text)' }}
        >
          PTScribe
        </span>
      </header>

      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '40px 24px',
          minHeight: 'calc(100dvh - 51px)',
        }}
      >
        <div style={{ textAlign: 'center', display: 'grid', gap: 6, marginBottom: 28 }}>
          <Eyebrow>Getting ready</Eyebrow>
          <h1
            style={{
              fontSize: 'var(--text-2xl)',
              fontWeight: 600,
              letterSpacing: '-0.01em',
              margin: 0,
            }}
          >
            Checking your setup
          </h1>
          <p
            style={{
              fontSize: 'var(--text-sm)',
              color: 'var(--color-pt-text-2)',
              maxWidth: 460,
              margin: '0 auto',
              lineHeight: 1.5,
            }}
          >
            A one-time check before you record — confirms audio capture &amp; on-device
            transcription will work.
          </p>
        </div>

        <SurfaceCard padding={0} style={{ width: 560, maxWidth: '100%' }}>
          <ul aria-label="Setup checks" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {CHECK_ORDER.map((id, i) => (
              <CheckRow
                key={id}
                id={id}
                result={state[id]}
                last={i === CHECK_ORDER.length - 1}
                extra={
                  id === 'mic' && micBars.length > 0 ? <MicWaveform bars={micBars} /> : undefined
                }
              />
            ))}
          </ul>
        </SurfaceCard>

        <div style={{ display: 'flex', gap: 12, marginTop: 22, alignItems: 'center' }}>
          <PtButton
            variant="ghost"
            onClick={() => finishGate(demo ? `/sessions/${DEMO_SESSION_ID}` : '/today')}
            onMouseEnter={() => {
              cancelHoveredRef.current = true;
            }}
            onMouseLeave={() => {
              cancelHoveredRef.current = false;
            }}
          >
            Cancel
          </PtButton>
          <PtButton variant="primary" onClick={() => finishGate(continueTarget)}>
            Continue to recording →
          </PtButton>
        </div>

        <p style={{ marginTop: 12, fontSize: 'var(--text-xs)', color: 'var(--color-pt-text-3)' }}>
          Transcription runs locally. Off-device AI enhancements available.
        </p>
      </div>
    </div>
  );
}

// ── Standalone check runners (module scope keeps the component lean) ─────────────

type UpdateFn = (id: CheckId, patch: Partial<CheckResult>) => void;

async function runBrowserCheck(update: UpdateFn) {
  update('browser', { status: 'active', detail: 'Detecting capabilities…' });

  // Required capabilities — a missing one hard-blocks recording.
  const missing: string[] = [];
  if (
    typeof AudioContext === 'undefined' &&
    typeof (window as { webkitAudioContext?: unknown }).webkitAudioContext === 'undefined'
  )
    missing.push('audio capture');
  if (typeof MediaRecorder === 'undefined') missing.push('audio recording');
  if (typeof navigator.storage === 'undefined' || typeof navigator.storage.estimate !== 'function')
    missing.push('storage estimation');
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.compile !== 'function')
    missing.push('on-device transcription (WebAssembly)');

  const info = await detectBrowser();
  const label = browserLabel(info);

  if (missing.length > 0) {
    update('browser', {
      status: 'fail',
      detail: `${label} is missing ${missing.join(', ')} — use Chrome, Edge or Brave`,
      fix: {
        label: "Copy this page's URL",
        onClick: () => void navigator.clipboard?.writeText(window.location.href),
      },
    });
    return;
  }

  // Capabilities present but engine outside the tested set: allow, but flag.
  if (!TESTED_FAMILIES.has(info.family)) {
    update('browser', {
      status: 'warn',
      detail: `${label} · all APIs present, but untested — Chrome, Edge or Brave recommended`,
    });
    return;
  }

  update('browser', { status: 'pass', detail: `${label} · all APIs supported` });
}

async function runStorageCheck(update: UpdateFn) {
  update('storage', { status: 'active', detail: 'Checking quota…' });
  try {
    // Reduce eviction risk so cached models survive between visits.
    await navigator.storage?.persist?.();
    const est = await navigator.storage.estimate();
    const available = (est.quota ?? 0) - (est.usage ?? 0);
    if (available < 200 * MB) {
      update('storage', { status: 'fail', detail: 'Storage full — free ~1 GB to continue' });
    } else if (available < GB) {
      update('storage', {
        status: 'warn',
        detail: `${fmtMb(available)} available · long visits may not save`,
      });
    } else {
      update('storage', { status: 'pass', detail: `${(available / GB).toFixed(1)} GB available` });
    }
  } catch {
    update('storage', { status: 'pass', detail: 'Storage available' });
  }
}
