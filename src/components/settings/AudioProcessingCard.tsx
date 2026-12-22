import { Field, TextInput, Select } from '@/components/ui/Field';
import { Eyebrow, SurfaceCard } from '@/components/design';
import { useSettings } from '@/contexts/SettingsProvider';

export function AudioProcessingCard() {
  const { settings, updateAudio } = useSettings();

  return (
    <SurfaceCard padding={18}>
      <div style={{ display: 'grid', gap: 12 }}>
        <Eyebrow>Audio cleanup</Eyebrow>
        <p style={{ fontSize: 'var(--text-sm)', color: 'var(--color-pt-text-3)', margin: 0 }}>
          Makes audio shorter before it is transcribed. Your original clip recordings don&apos;t
          change.
        </p>
        <div style={{ maxWidth: 360, display: 'grid', gap: 12 }}>
          <Field label="Trim silence" hint="Cuts long pauses before transcription.">
            <Select
              value={settings.audio.silenceDetection.enabled ? 'on' : 'off'}
              onChange={(e) =>
                updateAudio({
                  silenceDetection: {
                    ...settings.audio.silenceDetection,
                    enabled: e.target.value === 'on',
                  },
                })
              }
            >
              <option value="off">Off</option>
              <option value="on">On</option>
            </Select>
          </Field>

          {settings.audio.silenceDetection.enabled && (
            <>
              <Field label="How much silence to cut">
                <Select
                  value={settings.audio.silenceDetection.sensitivity}
                  onChange={(e) =>
                    updateAudio({
                      silenceDetection: {
                        ...settings.audio.silenceDetection,
                        sensitivity: e.target.value as 'low' | 'medium' | 'high',
                      },
                    })
                  }
                >
                  <option value="low">More (may clip quiet speech)</option>
                  <option value="medium">Balanced (recommended)</option>
                  <option value="high">Less (only obvious dead air)</option>
                </Select>
              </Field>

              <Field
                label="Buffer around speech (milliseconds)"
                hint="Audio kept before and after speech so words aren't cut off. Default: 400."
              >
                <TextInput
                  type="number"
                  min={0}
                  max={2000}
                  step={50}
                  value={String(settings.audio.silenceDetection.padMs)}
                  onChange={(e) => {
                    const n = Math.max(0, Math.min(2000, Number(e.target.value) || 0));
                    updateAudio({
                      silenceDetection: { ...settings.audio.silenceDetection, padMs: n },
                    });
                  }}
                />
              </Field>
            </>
          )}

          <Field
            label="Speed up audio"
            hint="Applies only to cloud transcription (Improve with AI). Faster audio can lower accuracy."
          >
            <Select
              value={settings.audio.speedUp.enabled ? 'on' : 'off'}
              onChange={(e) =>
                updateAudio({
                  speedUp: { ...settings.audio.speedUp, enabled: e.target.value === 'on' },
                })
              }
            >
              <option value="off">Off</option>
              <option value="on">On</option>
            </Select>
          </Field>

          {settings.audio.speedUp.enabled && (
            <Field label="Speed">
              <Select
                value={String(settings.audio.speedUp.speed)}
                onChange={(e) =>
                  updateAudio({
                    speedUp: {
                      ...settings.audio.speedUp,
                      speed: Number(e.target.value) as 1.25 | 1.5 | 1.75,
                    },
                  })
                }
              >
                <option value="1.25">1.25× (about 20% shorter)</option>
                <option value="1.5">1.5× (about 33% shorter)</option>
                <option value="1.75">1.75× (about 43% shorter)</option>
              </Select>
            </Field>
          )}
        </div>
      </div>
    </SurfaceCard>
  );
}
