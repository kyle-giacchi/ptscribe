import { Copy } from 'lucide-react';
import { toast } from 'sonner';
import { Field, TextInput } from '@/components/ui/Field';
import { Eyebrow, PtButton, SurfaceCard } from '@/components/design';
import { useClinician } from '@/contexts/ClinicianProvider';

function buildOnboardingLink(origin: string, practiceName: string | undefined): string {
  const base = `${origin}/setup?role=clinician`;
  return practiceName ? `${base}&clinic=${encodeURIComponent(practiceName)}` : base;
}

export function ClinicianProfileCard() {
  const { clinician, setClinician } = useClinician();

  // D14 — Copy onboarding link. Practice name is optional; we omit the param
  // when missing rather than disabling the button.
  function handleCopyOnboardingLink() {
    const url = buildOnboardingLink(window.location.origin, clinician.practiceName);
    navigator.clipboard
      .writeText(url)
      .then(() => toast.success('Onboarding link copied'))
      .catch(() => toast.error('Could not copy link'));
  }

  return (
    <SurfaceCard padding={18}>
      <div style={{ display: 'grid', gap: 12 }}>
        <Eyebrow>Clinician profile</Eyebrow>
        <p style={{ fontSize: 'var(--text-sm)', color: 'var(--color-pt-text-3)', margin: 0 }}>
          Printed on exported PDF notes. Changes save as you type.
        </p>
        <div
          style={{
            display: 'grid',
            gap: 10,
            gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          }}
        >
          <Field label="Name">
            <TextInput
              value={clinician.name}
              onChange={(e) => setClinician({ name: e.target.value })}
            />
          </Field>
          <Field label="Credentials" hint="Shown after your name, for example DPT, OCS.">
            <TextInput
              value={clinician.credentials}
              onChange={(e) => setClinician({ credentials: e.target.value })}
            />
          </Field>
          <Field label="Practice name">
            <TextInput
              value={clinician.practiceName ?? ''}
              onChange={(e) => setClinician({ practiceName: e.target.value })}
            />
          </Field>
          <Field label="NPI" hint="Your 10-digit National Provider Identifier.">
            <TextInput
              value={clinician.npi ?? ''}
              onChange={(e) => setClinician({ npi: e.target.value })}
            />
          </Field>
          <Field label="Phone">
            <TextInput
              value={clinician.phone ?? ''}
              onChange={(e) => setClinician({ phone: e.target.value })}
            />
          </Field>
          <Field label="Email">
            <TextInput
              value={clinician.email ?? ''}
              onChange={(e) => setClinician({ email: e.target.value })}
            />
          </Field>
        </div>
        <Field label="Practice address">
          <TextInput
            value={clinician.practiceAddress ?? ''}
            onChange={(e) => setClinician({ practiceAddress: e.target.value })}
          />
        </Field>
        <Field label="Signature block" hint="Closing text added at the end of exported PDF notes.">
          <textarea
            className="input"
            style={{ minHeight: 80, fontSize: 'var(--text-base)' }}
            value={clinician.signatureBlock ?? ''}
            onChange={(e) => setClinician({ signatureBlock: e.target.value })}
          />
        </Field>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <PtButton
            variant="ghost"
            iconLeft={<Copy size={14} strokeWidth={2} />}
            onClick={handleCopyOnboardingLink}
          >
            Copy setup link for a colleague
          </PtButton>
        </div>
      </div>
    </SurfaceCard>
  );
}
