import { useRef, useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { Eyebrow, PtButton, SurfaceCard } from '@/components/design';
import { ConfirmBanner } from '@/components/sessions/ConfirmBanner';
import { useAppData } from '@/contexts/AppDataProvider';
import { exportBackup, importBackup } from '@/services/BackupService';
import { vault } from '@/lib/vault/vault';
import { auditLog } from '@/lib/audit/auditLog';
import { downloadFile } from '@/utils/download';

export function BackupRestoreCard() {
  const { appData, bulkUpdate } = useAppData();
  const importRef = useRef<HTMLInputElement>(null);
  const [pendingExport, setPendingExport] = useState(false);

  async function handleExport() {
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const text = await exportBackup(appData);
      const suffix = vault.isUnlocked() ? 'encrypted' : 'plaintext';
      downloadFile(`ptnotes-backup-${stamp}-${suffix}.json`, text, 'application/json');
      void auditLog.append('backup:exported');
      toast.success(
        vault.isUnlocked()
          ? 'Encrypted backup downloaded — restore it on any device with this vault passphrase.'
          : 'Backup downloaded (unencrypted — set up a vault passphrase to encrypt future backups).',
      );
    } catch (e) {
      toast.error(`Export failed: ${(e as Error).message}`);
    }
  }

  async function handleImport(file: File) {
    try {
      const text = await file.text();
      let result = await importBackup(text);
      // Portable backup from another device: the local vault can't decrypt it,
      // so ask for the passphrase it was created with and retry once.
      if (!result.ok && result.error.code === 'PASSPHRASE_REQUIRED') {
        const secret = window.prompt(
          'This backup was created on another device. Enter the vault passphrase (or recovery code) it was created with to restore it:',
        );
        if (!secret) return;
        // The entered secret may be either — try it as both.
        result = await importBackup(text, { passphrase: secret, recoveryCode: secret });
      }
      if (!result.ok) {
        toast.error(result.error.message);
        return;
      }
      bulkUpdate(result.data);
      void auditLog.append('backup:imported');
      toast.success(result.encrypted ? 'Encrypted backup restored' : 'Backup restored');
    } catch (e) {
      toast.error(`Import failed: ${(e as Error).message}`);
    }
  }

  return (
    <SurfaceCard padding={18}>
      <div style={{ display: 'grid', gap: 10 }}>
        <Eyebrow>Backup &amp; restore</Eyebrow>
        <p style={{ fontSize: 'var(--text-sm)', color: 'var(--color-pt-text-3)', margin: 0 }}>
          Your patient list, sessions, notes, templates, and exercises are exported as a single JSON
          file. Audio recordings stay in this browser and are not part of the JSON backup.
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <PtButton
            variant="ghost"
            iconLeft={<Download size={14} strokeWidth={2} />}
            onClick={() => {
              if (vault.isUnlocked()) void handleExport();
              else setPendingExport(true);
            }}
          >
            Download backup
          </PtButton>
          <PtButton
            variant="ghost"
            iconLeft={<Upload size={14} strokeWidth={2} />}
            onClick={() => importRef.current?.click()}
          >
            Restore from file
          </PtButton>
          <input
            ref={importRef}
            type="file"
            accept="application/json"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleImport(file);
              if (importRef.current) importRef.current.value = '';
            }}
          />
        </div>
        {pendingExport && (
          <ConfirmBanner
            message="The vault is not enabled. This backup will contain unencrypted clinical data."
            confirmLabel="Yes, download"
            onCancel={() => setPendingExport(false)}
            onConfirm={() => {
              setPendingExport(false);
              void handleExport();
            }}
          />
        )}
      </div>
    </SurfaceCard>
  );
}
