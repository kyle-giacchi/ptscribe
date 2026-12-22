import { Eyebrow, PtButton, SurfaceCard } from '@/components/design';
import { ChangePassphraseForm } from '@/components/vault/ChangePassphraseForm';
import { vault } from '@/lib/vault/vault';

export function VaultSecurityCard() {
  return (
    <SurfaceCard padding={18}>
      <div style={{ display: 'grid', gap: 12 }}>
        <Eyebrow>Encryption passphrase</Eyebrow>
        <p
          style={{
            fontSize: 'var(--text-sm)',
            color: 'var(--color-pt-text-3)',
            margin: 0,
            lineHeight: 1.5,
          }}
        >
          Your data on this device is encrypted with this passphrase. Closing the tab locks it. Use
          Lock now before handing the device to someone else.
        </p>
        <ChangePassphraseForm />
        <div>
          <PtButton
            variant="ghost"
            onClick={() => {
              vault.lock();
              window.location.reload();
            }}
          >
            Lock now
          </PtButton>
        </div>
      </div>
    </SurfaceCard>
  );
}
