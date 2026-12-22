import { Eyebrow, SurfaceCard } from '@/components/design';
import { AuditLogPanel } from '@/components/audit/AuditLogPanel';

export function AuditLogCard() {
  return (
    <SurfaceCard padding={18}>
      <div style={{ display: 'grid', gap: 12 }}>
        <Eyebrow>Audit log</Eyebrow>
        <p
          style={{
            fontSize: 'var(--text-sm)',
            color: 'var(--color-pt-text-3)',
            margin: 0,
            lineHeight: 1.5,
          }}
        >
          A tamper-evident record of unlocks, note generation and backups. Verify chain checks that
          no entry was changed or removed.
        </p>
        <AuditLogPanel />
      </div>
    </SurfaceCard>
  );
}
