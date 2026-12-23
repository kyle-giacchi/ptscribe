import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, EyeOff, AlertCircle, Sparkles } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { usePrivacyFilter, type ScrubResult } from '@/hooks/usePrivacyFilter';
import { resolvePiiModel } from '@/services/ai/client/privacyFilter';
import { useSettings } from '@/contexts/SettingsProvider';
import type { PiiScrubDebug } from '@/contexts/DebugDrawerProvider';

interface Props {
  open: boolean;
  transcript: string;
  onApply: (scrubbed: string) => void;
  onClose: () => void;
  /** Reports each scrub run to the Debug Menu (regex pass, deep scan, errors). */
  onScrubDebug?: (debug: PiiScrubDebug) => void;
}

type ScanState = 'ready' | 'scanning' | 'error';

type DiffPart =
  | { type: 'same'; text: string }
  | { type: 'removed'; text: string }
  | { type: 'added'; text: string };

function computeWordDiff(original: string, scrubbed: string): DiffPart[] {
  // Tokenise preserving whitespace so the diff re-joins cleanly
  const origTokens = original.split(/(\s+)/);
  const scrubbedTokens = scrubbed.split(/(\s+)/);
  const n = origTokens.length;
  const m = scrubbedTokens.length;

  // LCS DP table (n*m is fine for PT-note lengths)
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      dp[i][j] =
        origTokens[i - 1] === scrubbedTokens[j - 1]
          ? dp[i - 1][j - 1] + 1
          : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }

  // Backtrack to build the diff sequence
  const raw: DiffPart[] = [];
  let i = n,
    j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && origTokens[i - 1] === scrubbedTokens[j - 1]) {
      raw.unshift({ type: 'same', text: origTokens[i - 1] });
      i--;
      j--;
    } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
      raw.unshift({ type: 'added', text: scrubbedTokens[j - 1] });
      j--;
    } else {
      raw.unshift({ type: 'removed', text: origTokens[i - 1] });
      i--;
    }
  }

  // Collapse consecutive same-type parts for cleaner rendering
  const parts: DiffPart[] = [];
  for (const part of raw) {
    const last = parts[parts.length - 1];
    if (last && last.type === part.type) last.text += part.text;
    else parts.push({ ...part });
  }
  return parts;
}

export function PIIScrubModal({ open, transcript, onApply, onClose, onScrubDebug }: Props) {
  const { scrubProgress, scrubbing, scrubRegex, scrubModel } = usePrivacyFilter();
  const { settings } = useSettings();
  const [scanState, setScanState] = useState<ScanState>('ready');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  // Deep-scan (NER) result, when the user opts in, and the text it was made from.
  const [deepScan, setDeepScan] = useState<{ text: string; result: ScrubResult } | null>(null);
  // The transcript can be edited while a scan runs; applying an old result would undo the edits.
  const deepResult = deepScan?.text === transcript ? deepScan.result : null;

  // A scan outlives the closed window, so its end needs to know whether anyone is watching.
  const view = useRef<'open' | 'closed' | 'gone'>('closed');
  useEffect(() => {
    view.current = open ? 'open' : 'closed';
    return () => {
      view.current = 'gone';
    };
  }, [open]);

  const hasText = transcript.trim().length > 0;
  const piiModel = resolvePiiModel(settings.session.piiModel);

  // Instant regex pass — pure + synchronous, so derive it during render.
  const regexResult = useMemo<ScrubResult>(
    () => (hasText ? scrubRegex(transcript) : { scrubbed: transcript, entityCount: 0, spans: [] }),
    [hasText, transcript, scrubRegex],
  );

  const deepScanned = deepResult !== null;
  const active = deepResult ?? regexResult;
  const { entityCount, scrubbed: scrubbedText } = active;

  // Mirror each meaningful scrub state into the Debug Menu. Keyed on stable
  // primitives (not the result object, which is recreated each render) so it
  // fires on real transitions: open, regex recount, and deep-scan completion.
  useEffect(() => {
    if (!open || !hasText) return;
    onScrubDebug?.({
      ts: Date.now(),
      mode: deepScanned ? 'deep' : 'regex',
      regexCount: regexResult.entityCount,
      modelAdded: deepScanned ? Math.max(0, entityCount - regexResult.entityCount) : 0,
      entityTotal: entityCount,
      model: piiModel,
    });
    // onScrubDebug is a stable setter from the parent; deliberately omitted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, hasText, deepScanned, entityCount, regexResult.entityCount, piiModel]);

  const diffParts = useMemo<DiffPart[]>(
    () => computeWordDiff(transcript, scrubbedText),
    [transcript, scrubbedText],
  );

  /** Closing during a scan leaves it running; reopening shows its progress or result. */
  function handleClose() {
    if (scanState !== 'scanning') {
      setScanState('ready');
      setErrorMsg(null);
      setDeepScan(null);
    }
    onClose();
  }

  async function handleDeepScan() {
    setScanState('scanning');
    setErrorMsg(null);
    try {
      const result = await scrubModel(transcript, regexResult.spans);
      setDeepScan({ text: transcript, result });
      setScanState('ready');
      if (view.current === 'closed') toast.success('Deep scan finished. Open Scrub to review it.');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'PII scan failed — try again';
      setErrorMsg(message);
      setScanState('error');
      if (view.current === 'closed') toast.error('Deep scan failed. Open Scrub to try again.');
      onScrubDebug?.({
        ts: Date.now(),
        mode: 'deep',
        regexCount: regexResult.entityCount,
        modelAdded: 0,
        entityTotal: regexResult.entityCount,
        model: piiModel,
        error: message,
      });
    }
  }

  function handleApply() {
    onApply(scrubbedText);
    handleClose();
  }

  return (
    <Modal open={open} onClose={handleClose} title="Scrub PII" size="xl">
      <p className="text-base" style={{ color: 'var(--color-fg-muted)' }}>
        Structured identifiers (email, phone, SSN, record and policy numbers) are matched instantly
        on-device. Run a deep scan to also catch names, places and dates with the local AI model. It
        can miss some, so read through the transcript too. Review the diff before applying — the
        scrubbed version replaces your edited transcript.
      </p>

      {/* Diff / preview area */}
      <div
        className="overflow-y-auto rounded-lg border"
        style={{
          maxHeight: 340,
          padding: '12px 16px',
          borderColor: 'var(--color-pt-border)',
          background: 'var(--color-pt-surface-alt)',
          fontSize: 'var(--text-sm)',
          lineHeight: '1.8',
          fontFamily: 'ui-monospace, monospace',
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
        }}
      >
        {!hasText && (
          <span style={{ color: 'var(--color-pt-text-2)' }}>
            <em>No transcript to scan.</em>
          </span>
        )}

        {scanState === 'scanning' && (
          <span
            className="flex items-center gap-2"
            style={{ color: 'var(--color-fg-muted)', fontFamily: 'inherit' }}
          >
            <Loader2 size={13} className="shrink-0 animate-spin" />
            {scrubProgress ?? 'Scanning…'}
          </span>
        )}

        {hasText && scanState === 'ready' && (
          <>
            {diffParts.map((part, idx) => {
              if (part.type === 'same') return <span key={idx}>{part.text}</span>;
              if (part.type === 'removed') {
                return (
                  <del
                    key={idx}
                    style={{
                      color: 'var(--color-negative)',
                      textDecoration: 'line-through',
                      background: 'color-mix(in oklab, #dc2626 10%, transparent)',
                      borderRadius: 2,
                    }}
                  >
                    {part.text}
                  </del>
                );
              }
              return (
                <ins
                  key={idx}
                  style={{
                    color: 'var(--color-success, #16a34a)',
                    textDecoration: 'none',
                    background: 'color-mix(in oklab, #16a34a 12%, transparent)',
                    borderRadius: 2,
                    padding: '0 1px',
                  }}
                >
                  {part.text}
                </ins>
              );
            })}
          </>
        )}

        {scanState === 'error' && (
          <span
            className="flex items-start gap-2"
            style={{ color: 'var(--color-negative)', fontFamily: 'inherit' }}
          >
            <AlertCircle size={13} style={{ marginTop: 2, flexShrink: 0 }} />
            {errorMsg}
          </span>
        )}
      </div>

      {scanState === 'scanning' && (
        <p className="text-base" style={{ color: 'var(--color-fg-muted)' }}>
          The first scan downloads about 110 MB, which can take a few minutes. You can close this
          window and keep working on this session.
        </p>
      )}

      {/* Entity count summary */}
      {hasText && scanState === 'ready' && (
        <p
          className="text-base"
          style={{ color: entityCount === 0 ? 'var(--color-fg-muted)' : 'var(--color-pt-accent)' }}
        >
          {entityCount === 0
            ? deepScanned
              ? 'No PII detected — transcript looks clean.'
              : 'No structured PII found. Run a deep scan to check for names, places and dates.'
            : `${entityCount} item${entityCount !== 1 ? 's' : ''} flagged for redaction${deepScanned ? '' : ' (deep scan can find more)'}.`}
        </p>
      )}

      {/* Footer actions */}
      <div className="flex items-center justify-between gap-2">
        <button type="button" className="btn btn-ghost" onClick={handleClose}>
          {scanState === 'scanning'
            ? 'Continue in background'
            : scanState === 'ready' && entityCount === 0 && deepScanned
              ? 'Close'
              : 'Cancel'}
        </button>

        <div className="flex items-center gap-2">
          {(scanState === 'ready' || scanState === 'error') && !deepScanned && hasText && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={handleDeepScan}
              disabled={scrubbing || !transcript.trim()}
            >
              <Sparkles size={13} strokeWidth={2} />
              {scanState === 'error' ? 'Retry deep scan' : 'Deep scan with AI'}
            </button>
          )}

          {scanState === 'ready' && entityCount > 0 && (
            <button
              type="button"
              className="btn"
              style={{ background: 'var(--color-pt-accent-deep)', color: '#fff', border: 'none' }}
              onClick={handleApply}
            >
              <EyeOff size={13} strokeWidth={2} />
              Apply {entityCount} redaction{entityCount !== 1 ? 's' : ''}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
