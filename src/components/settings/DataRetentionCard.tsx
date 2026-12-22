import { Field, Select } from '@/components/ui/Field';
import { Eyebrow, SurfaceCard } from '@/components/design';
import { useSettings } from '@/contexts/SettingsProvider';

export function DataRetentionCard() {
  const { settings, setAutoDeleteAudioAfterDays } = useSettings();

  return (
    <SurfaceCard padding={18}>
      <div style={{ display: 'grid', gap: 12 }}>
        <Eyebrow>Audio retention</Eyebrow>
        <p
          style={{
            fontSize: 'var(--text-sm)',
            color: 'var(--color-pt-text-3)',
            margin: 0,
            lineHeight: 1.5,
          }}
        >
          Recordings contain patient information. You can delete them automatically and keep the
          transcripts and notes.
        </p>
        <div style={{ maxWidth: 280 }}>
          <Field
            label="Delete audio after"
            hint="Counted from when a session is finalized; unfinalized sessions keep audio. Checked when the app starts."
          >
            <Select
              value={String(settings.retention.autoDeleteAudioAfterDays ?? '')}
              onChange={(e) =>
                setAutoDeleteAudioAfterDays(e.target.value ? Number(e.target.value) : undefined)
              }
            >
              <option value="">Never (keep audio)</option>
              <option value="7">7 days</option>
              <option value="14">14 days</option>
              <option value="30">30 days</option>
              <option value="60">60 days</option>
              <option value="90">90 days</option>
            </Select>
          </Field>
        </div>
      </div>
    </SurfaceCard>
  );
}
