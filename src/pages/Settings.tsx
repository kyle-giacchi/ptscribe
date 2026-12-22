import { useNavigate, useParams } from 'react-router-dom';
import { Eyebrow, SegmentedControl } from '@/components/design';
import { IOSInstallBanner } from '@/components/settings/IOSInstallBanner';
import { VaultSecurityCard } from '@/components/settings/VaultSecurityCard';
import { SecurityComplianceCard } from '@/components/settings/SecurityComplianceCard';
import { AuditLogCard } from '@/components/settings/AuditLogCard';
import { DataRetentionCard } from '@/components/settings/DataRetentionCard';
import { ClinicianProfileCard } from '@/components/settings/ClinicianProfileCard';
import { AiProvidersCard } from '@/components/settings/AiProvidersCard';
import { AccountPlanCard } from '@/components/settings/AccountPlanCard';
import { PhiPrivacyCard } from '@/components/settings/PhiPrivacyCard';
import { PasskeySecurityPanel } from '@/components/settings/PasskeySecurityPanel';
import { isDemoMode } from '@/lib/demoMode';
import { AppearanceCard } from '@/components/settings/AppearanceCard';
import { RecordingWorkflowCard } from '@/components/settings/RecordingWorkflowCard';
import { AudioProcessingCard } from '@/components/settings/AudioProcessingCard';
import { LocalUsageCard } from '@/components/settings/LocalUsageCard';
import { BackupRestoreCard } from '@/components/settings/BackupRestoreCard';
import { RecoveryCodeCard } from '@/components/settings/RecoveryCodeCard';
import { OnDeviceModelCard } from '@/components/settings/OnDeviceModelCard';
import { DiagnosticsCard } from '@/components/settings/DiagnosticsCard';
import { ResetCard } from '@/components/settings/ResetCard';
import { Templates } from '@/pages/Templates';
import { Exercises } from '@/pages/Exercises';
import { OrgSettings } from '@/pages/OrgSettings';
import { useAuth } from '@/contexts/AuthContext';

/**
 * Tabs are path segments (`/settings/api`) rather than query params so that
 * NavLink active-state and the browser back button behave without special cases.
 */
const TABS = [
  {
    value: 'profile',
    label: 'Profile',
    description: 'Your details for exported notes, display preferences, and plan.',
    maxWidth: 720,
  },
  {
    value: 'recording',
    label: 'Recording',
    description: 'Captions, audio cleanup, and the on-device transcription model.',
    maxWidth: 720,
  },
  {
    value: 'api',
    label: 'AI & privacy',
    description: 'Who writes your notes, API keys, and what leaves this device.',
    maxWidth: 720,
  },
  {
    value: 'security',
    label: 'Security',
    description: 'Sign-in, encryption passphrase, recovery code, and audit log.',
    maxWidth: 720,
  },
  {
    value: 'data',
    label: 'Data',
    description: 'Audio retention, backups, usage, troubleshooting, and erase.',
    maxWidth: 720,
  },
  {
    value: 'templates',
    label: 'Note templates',
    description: 'One template per visit type. Built-in formats are read-only.',
    maxWidth: 980,
  },
  {
    value: 'exercises',
    label: 'Exercises',
    description: "Reference catalog you can prescribe from a patient's plan of care.",
    maxWidth: 980,
  },
  {
    value: 'organization',
    label: 'Organization',
    description: 'Members, invites, shared API keys, and organization policy.',
    maxWidth: 720,
  },
] as const;

type TabValue = (typeof TABS)[number]['value'];

export function Settings() {
  const { tab } = useParams<{ tab?: string }>();
  const navigate = useNavigate();

  const { currentUser } = useAuth();

  // Personal accounts also carry role 'owner', so orgId has to be checked too.
  const isOrgOwner = !!currentUser?.orgId && currentUser.role === 'owner';
  const tabs = TABS.filter((t) => t.value !== 'organization' || isOrgOwner);

  const active: TabValue = tabs.find((t) => t.value === tab)?.value ?? 'profile';
  const activeTab = TABS.find((t) => t.value === active)!;

  return (
    <div style={{ padding: 22, width: '100%' }}>
      <style>{`
        /* Flatten nested SurfaceCard chrome into a divided list — no boxes, no shadows. */
        .settings-flat > * {
          background: transparent !important;
          border: none !important;
          border-radius: 0 !important;
          box-shadow: none !important;
          padding: 18px 4px !important;
        }
        .settings-flat > *:not(:last-child) {
          border-bottom: 1px solid var(--color-pt-border) !important;
        }
      `}</style>

      <div
        style={{
          maxWidth: activeTab.maxWidth,
          margin: '0 auto',
          display: 'grid',
          gap: 18,
          alignContent: 'start',
        }}
      >
        <div style={{ display: 'grid', gap: 10 }}>
          <div style={{ display: 'grid', gap: 4 }}>
            <Eyebrow>Settings</Eyebrow>
            <p style={{ fontSize: 'var(--text-sm)', color: 'var(--color-pt-text-3)', margin: 0 }}>
              {activeTab.description}
            </p>
          </div>
          <SegmentedControl
            value={active}
            onChange={(v) => navigate(v === 'profile' ? '/settings' : `/settings/${v}`)}
            items={tabs.map((t) => ({ value: t.value, label: t.label }))}
          />
        </div>

        <div role="tabpanel" aria-label={activeTab.label}>
          {active === 'profile' && (
            <div className="settings-flat">
              <IOSInstallBanner />
              <ClinicianProfileCard />
              <AppearanceCard />
              <AccountPlanCard />
            </div>
          )}
          {active === 'recording' && (
            <div className="settings-flat">
              <RecordingWorkflowCard />
              <AudioProcessingCard />
              <OnDeviceModelCard />
            </div>
          )}
          {active === 'api' && (
            <div className="settings-flat">
              <AiProvidersCard />
              <PhiPrivacyCard />
            </div>
          )}
          {active === 'security' && (
            <div className="settings-flat">
              {/* Passkeys are meaningless in demo mode — the vault auto-unlocks. */}
              {!isDemoMode() && <PasskeySecurityPanel />}
              <VaultSecurityCard />
              <RecoveryCodeCard />
              <AuditLogCard />
              <SecurityComplianceCard />
            </div>
          )}
          {active === 'data' && (
            <div className="settings-flat">
              <DataRetentionCard />
              <BackupRestoreCard />
              <LocalUsageCard />
              <DiagnosticsCard />
              <ResetCard />
            </div>
          )}
          {active === 'templates' && <Templates embedded />}
          {active === 'exercises' && <Exercises embedded />}
          {active === 'organization' && <OrgSettings />}
        </div>
      </div>
    </div>
  );
}
