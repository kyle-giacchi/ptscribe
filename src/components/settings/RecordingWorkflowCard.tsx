import { Field, Select } from '@/components/ui/Field';
import { Eyebrow, SurfaceCard } from '@/components/design';
import { useSettings } from '@/contexts/SettingsProvider';

export function RecordingWorkflowCard() {
  const { settings, updateSession } = useSettings();

  return (
    <SurfaceCard padding={18}>
      <div style={{ display: 'grid', gap: 12 }}>
        <Eyebrow>Live captions</Eyebrow>
        <div style={{ maxWidth: 360 }}>
          <Field
            label="Show captions while recording"
            hint="Uses your browser's speech recognition, which may send audio to the browser maker's servers. Your recording is transcribed on this device either way."
          >
            <Select
              value={settings.session.webSpeechEnabled ? 'on' : 'off'}
              onChange={(e) => updateSession({ webSpeechEnabled: e.target.value === 'on' })}
            >
              <option value="off">Off (more private)</option>
              <option value="on">On</option>
            </Select>
          </Field>
        </div>
      </div>
    </SurfaceCard>
  );
}
