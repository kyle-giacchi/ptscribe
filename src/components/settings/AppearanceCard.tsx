import { Field, Select } from '@/components/ui/Field';
import { Eyebrow, SurfaceCard } from '@/components/design';
import { useSettings } from '@/contexts/SettingsProvider';

const TIMEZONE_GROUPS = [
  {
    label: 'United States',
    zones: [
      { label: 'Eastern Time (New York)', value: 'America/New_York' },
      { label: 'Central Time (Chicago)', value: 'America/Chicago' },
      { label: 'Mountain Time (Denver)', value: 'America/Denver' },
      { label: 'Mountain Time – Arizona (no DST)', value: 'America/Phoenix' },
      { label: 'Pacific Time (Los Angeles)', value: 'America/Los_Angeles' },
      { label: 'Alaska Time', value: 'America/Anchorage' },
      { label: 'Hawaii Time', value: 'Pacific/Honolulu' },
    ],
  },
  {
    label: 'Canada',
    zones: [
      { label: 'Atlantic Time (Halifax)', value: 'America/Halifax' },
      { label: 'Eastern Time (Toronto)', value: 'America/Toronto' },
      { label: 'Central Time (Winnipeg)', value: 'America/Winnipeg' },
      { label: 'Mountain Time (Edmonton)', value: 'America/Edmonton' },
      { label: 'Pacific Time (Vancouver)', value: 'America/Vancouver' },
    ],
  },
  {
    label: 'Europe',
    zones: [
      { label: 'London (GMT/BST)', value: 'Europe/London' },
      { label: 'Paris / Berlin / Rome (CET)', value: 'Europe/Paris' },
      { label: 'Helsinki / Kyiv (EET)', value: 'Europe/Helsinki' },
      { label: 'Moscow (MSK)', value: 'Europe/Moscow' },
    ],
  },
  {
    label: 'Asia & Pacific',
    zones: [
      { label: 'Dubai (GST)', value: 'Asia/Dubai' },
      { label: 'India (IST)', value: 'Asia/Kolkata' },
      { label: 'Singapore / Kuala Lumpur (SGT)', value: 'Asia/Singapore' },
      { label: 'China / Hong Kong (CST)', value: 'Asia/Shanghai' },
      { label: 'Japan / Korea (JST)', value: 'Asia/Tokyo' },
      { label: 'Sydney (AEST)', value: 'Australia/Sydney' },
      { label: 'Auckland (NZST)', value: 'Pacific/Auckland' },
    ],
  },
  {
    label: 'South America',
    zones: [
      { label: 'São Paulo (BRT)', value: 'America/Sao_Paulo' },
      { label: 'Buenos Aires (ART)', value: 'America/Argentina/Buenos_Aires' },
    ],
  },
  {
    label: 'Africa',
    zones: [
      { label: 'Cairo (EET)', value: 'Africa/Cairo' },
      { label: 'Lagos / West Africa (WAT)', value: 'Africa/Lagos' },
      { label: 'Johannesburg (SAST)', value: 'Africa/Johannesburg' },
    ],
  },
  {
    label: 'UTC',
    zones: [{ label: 'UTC', value: 'UTC' }],
  },
];

export function AppearanceCard() {
  const { settings, updateUi } = useSettings();
  const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;

  return (
    <SurfaceCard padding={18}>
      <div style={{ display: 'grid', gap: 12 }}>
        <Eyebrow>Display</Eyebrow>
        <div style={{ maxWidth: 360, display: 'grid', gap: 12 }}>
          <Field label="Theme" hint="System matches your device's light or dark setting.">
            <Select
              value={settings.ui.theme ?? 'system'}
              onChange={(e) => updateUi({ theme: e.target.value as 'system' | 'light' | 'dark' })}
            >
              <option value="system">System</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </Select>
          </Field>
          <Field label="Time zone" hint="Used for session dates and times throughout the app.">
            <Select
              value={settings.ui.timezone ?? ''}
              onChange={(e) => updateUi({ timezone: e.target.value || undefined })}
            >
              <option value="">Browser default ({browserTz})</option>
              {TIMEZONE_GROUPS.map((group) => (
                <optgroup key={group.label} label={group.label}>
                  {group.zones.map((z) => (
                    <option key={z.value} value={z.value}>
                      {z.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </Select>
          </Field>
        </div>
      </div>
    </SurfaceCard>
  );
}
