import { useState } from 'react';
import { Eraser, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Eyebrow, PtButton, SurfaceCard } from '@/components/design';
import { ConfirmBanner } from '@/components/sessions/ConfirmBanner';
import { useAppData } from '@/contexts/AppDataProvider';
import { audioRepository } from '@/services/AudioRepository';
import { dataRepository } from '@/services/DataRepository';
import { STORAGE_KEYS } from '@/lib/storageKeys';
import { defaultAppData } from '@/schemas';
import { auditLog } from '@/lib/audit/auditLog';

export function ResetCard() {
  const { resetAll } = useAppData();
  const [pendingReset, setPendingReset] = useState(false);

  async function handleReset() {
    try {
      await audioRepository.clear();
    } catch {
      /* ignore */
    }
    dataRepository.clearCorruptData();
    dataRepository.unblockSave();
    localStorage.removeItem(STORAGE_KEYS.pageModes);
    // Save fresh data first so there is never a window with no persisted state,
    // then reset in-memory (resetAll no longer calls clear).
    await dataRepository.save(defaultAppData());
    resetAll();
    void auditLog.append('data:reset');
    toast.success('All local data erased');
  }

  return (
    <SurfaceCard padding={18}>
      <div style={{ display: 'grid', gap: 10 }}>
        <Eyebrow>Reload or erase</Eyebrow>
        <p style={{ fontSize: 'var(--text-sm)', color: 'var(--color-pt-text-3)', margin: 0 }}>
          Erase all local data: patients, sessions, notes, templates, exercises, and audio. This
          cannot be undone, so download a backup first.
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <PtButton
            variant="ghost"
            iconLeft={<RefreshCw size={14} strokeWidth={2} />}
            onClick={() => window.location.reload()}
          >
            Reload app
          </PtButton>
          <PtButton
            variant="danger"
            iconLeft={<Eraser size={14} strokeWidth={2} />}
            onClick={() => setPendingReset(true)}
          >
            Erase everything
          </PtButton>
        </div>
        {pendingReset && (
          <ConfirmBanner
            message="Erase ALL local data — patients, sessions, notes, audio? This cannot be undone."
            confirmLabel="Yes, erase everything"
            onCancel={() => setPendingReset(false)}
            onConfirm={() => {
              setPendingReset(false);
              void handleReset();
            }}
          />
        )}
      </div>
    </SurfaceCard>
  );
}
