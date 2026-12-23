import { useState } from 'react';
import { HardDriveDownload } from 'lucide-react';
import { toast } from 'sonner';
import { Eyebrow, PtButton, SurfaceCard } from '@/components/design';
import { Field, Select } from '@/components/ui/Field';
import { ConfirmBanner } from '@/components/sessions/ConfirmBanner';
import { useSessions } from '@/contexts/SessionsProvider';
import { useSettings } from '@/contexts/SettingsProvider';
import {
  canUseAccurateModel,
  clearWhisperModelCache,
  downloadAccurateModel,
} from '@/services/ai/client/localWhisper';

export function OnDeviceModelCard() {
  const { sessions } = useSessions();
  const [modelBusy, setModelBusy] = useState(false);
  const [pendingClear, setPendingClear] = useState(false);
  const { settings, updateSession } = useSettings();
  const canUseAccurate = canUseAccurateModel();
  const accurate = canUseAccurate && (settings.session.accurateTranscription ?? false);

  async function handleAccuracyChange(on: boolean) {
    updateSession({ accurateTranscription: on });
    if (!on) return;
    // A fixed id keeps repeated toggling to one toast; the download itself is shared.
    const id = 'accurate-model';
    toast.loading('Downloading higher accuracy model…', { id });
    try {
      await downloadAccurateModel((msg) => toast.loading(msg, { id }));
      toast.success('Higher accuracy model downloaded', { id });
    } catch (e) {
      toast.error(
        `Could not download the higher accuracy model: ${(e as Error).message}. It will try again after your next recording.`,
        { id },
      );
    }
  }

  async function handleClearModel(confirmed: boolean) {
    // Guard: never pull the model out from under an in-flight session. The
    // model cache is app-global (see ADR-0002), so re-downloading mid-transcribe
    // would break the active worker.
    const inFlight = sessions.some((s) => s.status === 'recording' || s.status === 'transcribing');
    if (inFlight) {
      toast.error(
        'Finish or stop the active recording/transcription before re-downloading the model.',
      );
      return;
    }
    setPendingClear(!confirmed);
    if (!confirmed) return;
    setModelBusy(true);
    const t = toast.loading('Re-downloading on-device model…');
    try {
      await clearWhisperModelCache();
      if (accurate) await downloadAccurateModel();
      toast.success('On-device model re-downloaded', { id: t });
    } catch (e) {
      toast.error(`Could not re-download the model: ${(e as Error).message}`, { id: t });
    } finally {
      setModelBusy(false);
    }
  }

  return (
    <SurfaceCard padding={18}>
      <div style={{ display: 'grid', gap: 10 }}>
        <Eyebrow>Transcription model</Eyebrow>
        <p
          style={{
            fontSize: 'var(--text-sm)',
            color: 'var(--color-pt-text-3)',
            margin: 0,
            lineHeight: 1.5,
          }}
        >
          Transcribes recordings in your browser. It downloads once and stays on this device.
          Re-download it only if transcription stops working.
        </p>
        <div style={{ maxWidth: 360 }}>
          <Field
            label="Transcript accuracy"
            hint={
              canUseAccurate
                ? 'For the transcript made after recording; the live preview is unaffected. Higher accuracy takes about 3 times as long and needs a one-time download of about 250 MB.'
                : 'Higher accuracy needs a computer with more than 4 processor cores and at least 4 GB of memory.'
            }
          >
            <Select
              value={accurate ? 'accurate' : 'standard'}
              disabled={!canUseAccurate}
              onChange={(e) => void handleAccuracyChange(e.target.value === 'accurate')}
            >
              <option value="standard">Standard (faster)</option>
              <option value="accurate">Higher accuracy (slower)</option>
            </Select>
          </Field>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <PtButton
            variant="ghost"
            iconLeft={<HardDriveDownload size={14} strokeWidth={2} />}
            disabled={modelBusy}
            onClick={() => void handleClearModel(false)}
          >
            {modelBusy ? 'Re-downloading…' : 'Clear & re-download model'}
          </PtButton>
        </div>
        {pendingClear && (
          <ConfirmBanner
            message="Clear the on-device transcription model and download it again? Your patients, sessions, and notes are not affected."
            confirmLabel="Yes, re-download"
            onCancel={() => setPendingClear(false)}
            onConfirm={() => void handleClearModel(true)}
          />
        )}
      </div>
    </SurfaceCard>
  );
}
