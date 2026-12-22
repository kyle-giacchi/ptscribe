import { Field, Select } from '@/components/ui/Field';
import { Eyebrow, SurfaceCard } from '@/components/design';
import { useSettings } from '@/contexts/SettingsProvider';

export function PhiPrivacyCard() {
  const { settings, updateSession } = useSettings();

  return (
    <SurfaceCard padding={18}>
      <div style={{ display: 'grid', gap: 12 }}>
        <Eyebrow>Patient privacy (PHI)</Eyebrow>
        <div style={{ maxWidth: 360, display: 'grid', gap: 12 }}>
          <Field
            label="Ask before sending a transcript"
            hint="Gives you a chance to check for patient identifiers before each note is generated."
          >
            <Select
              value={settings.session.phiConfirmDismissed ? 'off' : 'on'}
              onChange={(e) => updateSession({ phiConfirmDismissed: e.target.value === 'off' })}
            >
              <option value="on">Ask every time (recommended)</option>
              <option value="off">Send without asking</option>
            </Select>
          </Field>
          <Field
            label="Model for finding identifiers"
            hint="Used by Scrub PII. Runs in your browser, so no text leaves this device."
          >
            <Select
              value={settings.session.piiModel ?? 'openai/privacy-filter'}
              onChange={(e) =>
                updateSession({ piiModel: e.target.value as 'openai/privacy-filter' })
              }
            >
              <option value="openai/privacy-filter">OpenAI Privacy Filter (recommended)</option>
              <option value="Xenova/bert-base-NER">
                BERT Base NER: names, organizations and places only
              </option>
            </Select>
          </Field>
        </div>
      </div>
    </SurfaceCard>
  );
}
