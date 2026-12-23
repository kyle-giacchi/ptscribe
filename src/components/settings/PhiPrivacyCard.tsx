import { Field, Select } from '@/components/ui/Field';
import { Eyebrow, SurfaceCard } from '@/components/design';
import { useSettings } from '@/contexts/SettingsProvider';
import { PRIVACY_FILTER_MODEL, resolvePiiModel } from '@/services/ai/client/privacyFilter';
import type { Settings } from '@/types';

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
              value={resolvePiiModel(settings.session.piiModel)}
              onChange={(e) =>
                updateSession({ piiModel: e.target.value as Settings['session']['piiModel'] })
              }
            >
              <option value={PRIVACY_FILTER_MODEL}>Stanford De-identifier (recommended)</option>
              <option value="Xenova/bert-base-NER">
                BERT Base NER: misses dates and most ID numbers
              </option>
            </Select>
          </Field>
        </div>
      </div>
    </SurfaceCard>
  );
}
