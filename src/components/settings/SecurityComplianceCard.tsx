import { useState } from 'react';
import { Eyebrow, PtButton, SurfaceCard } from '@/components/design';
import { HipaaDisclosure } from '@/components/disclosures/HipaaDisclosure';
import { useClinician } from '@/contexts/ClinicianProvider';
import { useSettings } from '@/contexts/SettingsProvider';

export function SecurityComplianceCard() {
  const { clinician } = useClinician();
  const { settings } = useSettings();
  const [show, setShow] = useState(false);
  const at = clinician.acknowledgedDisclosureAt;
  const version = settings.firstRun.disclosureVersion;

  return (
    <SurfaceCard padding={18}>
      <div style={{ display: 'grid', gap: 12 }}>
        <Eyebrow>HIPAA disclosure</Eyebrow>
        <p style={{ fontSize: 'var(--text-sm)', color: 'var(--color-pt-text-3)', margin: 0 }}>
          {at && version
            ? `You acknowledged version ${version} on ${new Date(at).toLocaleDateString()}.`
            : 'Not acknowledged yet.'}
        </p>
        <div>
          <PtButton variant="ghost" aria-expanded={show} onClick={() => setShow((v) => !v)}>
            {show ? 'Hide disclosure' : 'Read disclosure'}
          </PtButton>
        </div>
        {show && <HipaaDisclosure variant="full" />}
      </div>
    </SurfaceCard>
  );
}
