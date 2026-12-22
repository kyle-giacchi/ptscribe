import { useNavigate } from 'react-router-dom';
import { Activity } from 'lucide-react';
import { Eyebrow, PtButton, SurfaceCard } from '@/components/design';

export function DiagnosticsCard() {
  const navigate = useNavigate();

  return (
    <SurfaceCard padding={18}>
      <div style={{ display: 'grid', gap: 10 }}>
        <Eyebrow>Troubleshooting</Eyebrow>
        <p style={{ fontSize: 'var(--text-sm)', color: 'var(--color-pt-text-3)', margin: 0 }}>
          Recording or transcription not working? Check your browser, microphone, transcription
          model and storage.
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <PtButton
            variant="ghost"
            iconLeft={<Activity size={14} strokeWidth={2} />}
            onClick={() => navigate('/setup-check?return=/settings/data')}
          >
            Run setup check
          </PtButton>
        </div>
      </div>
    </SurfaceCard>
  );
}
