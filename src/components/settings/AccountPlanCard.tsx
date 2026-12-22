import { Eyebrow, SurfaceCard } from '@/components/design';
import { usePlan } from '@/hooks/usePlan';
import type { PlanTier } from '@/types/plans';

const TIER_LABELS: Record<PlanTier, string> = {
  demo: 'Demo',
  'personal-free': 'Personal · Free',
  'personal-premium': 'Personal · Premium',
  'enterprise-free': 'Enterprise · Free',
  'enterprise-premium': 'Enterprise · Premium',
};

const TIER_DESCRIPTIONS: Record<PlanTier, string> = {
  demo: 'Limited access for evaluation. Upgrade to unlock full features.',
  'personal-free': 'Solo clinician plan with generous monthly limits.',
  'personal-premium': 'Unlimited patients, sessions, and AI generations for individual clinicians.',
  'enterprise-free': 'Team plan with high monthly limits across up to 10 members.',
  'enterprise-premium': 'Unlimited everything for large teams and enterprise practices.',
};

const TIER_STYLE: Record<PlanTier, { bg: string; fg: string; border: string }> = {
  demo: { bg: '#fef9c3', fg: '#92400e', border: '#fde68a' },
  'personal-free': {
    bg: 'var(--color-pt-surface-mut)',
    fg: 'var(--color-pt-text-2)',
    border: 'var(--color-pt-border)',
  },
  'personal-premium': { bg: '#eff6ff', fg: '#1d4ed8', border: '#bfdbfe' },
  'enterprise-free': { bg: '#f0fdf4', fg: '#166534', border: '#bbf7d0' },
  'enterprise-premium': { bg: '#faf5ff', fg: '#7e22ce', border: '#e9d5ff' },
};

export function AccountPlanCard() {
  const { tier } = usePlan();
  const tierStyle = TIER_STYLE[tier];

  return (
    <SurfaceCard padding={18}>
      <div style={{ display: 'grid', gap: 12 }}>
        <Eyebrow>Plan</Eyebrow>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span
            style={{
              padding: '3px 10px',
              borderRadius: 20,
              fontSize: 'var(--text-xs)',
              fontWeight: 700,
              letterSpacing: '0.04em',
              background: tierStyle.bg,
              color: tierStyle.fg,
              border: `1px solid ${tierStyle.border}`,
            }}
          >
            {TIER_LABELS[tier]}
          </span>
          <span style={{ fontSize: 'var(--text-sm)', color: 'var(--color-pt-text-3)' }}>
            {TIER_DESCRIPTIONS[tier]}
          </span>
        </div>
      </div>
    </SurfaceCard>
  );
}
