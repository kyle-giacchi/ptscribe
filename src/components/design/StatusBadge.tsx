import { memo } from 'react';

export type StatusTone =
  'on-track' | 'plateau' | 'flagged' | 'new' | 'done' | 'live' | 'next' | 'upcoming';

const TONES: Record<
  StatusTone,
  { bg: string; border: string; dot: string; fg: string; defaultLabel: string; pulse?: boolean }
> = {
  'on-track': {
    bg: 'var(--color-pt-accent-soft)',
    border: 'var(--color-pt-accent-border)',
    dot: 'var(--color-pt-accent)',
    fg: 'var(--color-pt-accent-fg)',
    defaultLabel: 'On track',
  },
  plateau: {
    bg: 'var(--color-pt-amber-soft)',
    border: 'var(--color-pt-amber-border)',
    dot: 'var(--color-pt-amber)',
    fg: 'var(--color-pt-amber-fg)',
    defaultLabel: 'Plateau',
  },
  flagged: {
    bg: 'var(--color-pt-red-soft)',
    border: 'var(--color-pt-red-border)',
    dot: 'var(--color-pt-red)',
    fg: 'var(--color-pt-red-fg)',
    defaultLabel: 'Flagged',
  },
  new: {
    bg: 'var(--color-pt-violet-soft)',
    border: 'var(--color-pt-violet-border)',
    dot: 'var(--color-pt-violet)',
    fg: 'var(--color-pt-violet-fg)',
    defaultLabel: 'New',
  },
  done: {
    bg: 'transparent',
    border: 'transparent',
    dot: 'var(--color-pt-slate)',
    fg: 'var(--color-pt-text-2)',
    defaultLabel: 'Signed',
  },
  live: {
    bg: 'var(--color-pt-accent-soft)',
    border: 'var(--color-pt-accent-border)',
    dot: 'var(--color-pt-accent)',
    fg: 'var(--color-pt-accent-fg)',
    defaultLabel: 'Recording',
    pulse: true,
  },
  next: {
    bg: 'var(--color-pt-amber-soft)',
    border: 'var(--color-pt-amber-border)',
    dot: 'var(--color-pt-amber)',
    fg: 'var(--color-pt-amber-fg)',
    defaultLabel: 'Next up',
  },
  upcoming: {
    bg: 'transparent',
    border: 'transparent',
    dot: 'var(--color-pt-slate)',
    fg: 'var(--color-pt-text-2)',
    defaultLabel: 'Upcoming',
  },
};

interface StatusBadgeProps {
  tone: StatusTone;
  label?: string;
}

export const StatusBadge = memo(function StatusBadge({ tone, label }: StatusBadgeProps) {
  const t = TONES[tone];
  return (
    <span
      className="inline-flex items-center"
      style={{
        gap: 6,
        padding: '3px 9px',
        borderRadius: 999,
        background: t.bg,
        border: `1px solid ${t.border === 'transparent' ? 'transparent' : t.border}`,
        color: t.fg,
        fontSize: 'var(--text-xs)',
        fontWeight: 600,
      }}
    >
      <StatusDot color={t.dot} pulse={t.pulse} size={8} />
      <span>{label ?? t.defaultLabel}</span>
    </span>
  );
});

export const StatusDot = memo(function StatusDot({
  color,
  pulse,
  heartbeat,
  size = 8,
}: {
  color: string;
  pulse?: boolean;
  heartbeat?: boolean;
  size?: number;
}) {
  return (
    <span className="relative inline-block" style={{ width: size, height: size }}>
      <span
        className="absolute inset-0"
        style={{
          borderRadius: '50%',
          background: color,
          animation: heartbeat ? 'pts-heartbeat 1.4s ease-in-out infinite' : undefined,
          transformOrigin: 'center',
        }}
      />
      {pulse && (
        <span
          className="absolute"
          style={{
            inset: -3,
            borderRadius: '50%',
            border: `1px solid ${color}`,
            animation: 'pts-pulse 1.6s ease-out infinite',
          }}
        />
      )}
    </span>
  );
});
