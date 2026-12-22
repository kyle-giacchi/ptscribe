import { AppDataSchema } from '@/schemas';
import { safeLocalStorage } from '@/lib/safeStorage';
import { STORAGE_KEYS } from '@/lib/storageKeys';
import { migrate } from '@/utils/migrations';
import { vault } from '@/lib/vault/vault';
import type { AppData } from '@/types';

function looksLikeEnvelope(raw: string): boolean {
  try {
    const parsed = JSON.parse(raw);
    return (
      parsed?.v === 1 && typeof parsed.iv === 'string' && typeof parsed.ciphertext === 'string'
    );
  } catch {
    return false;
  }
}

// appData keys (profile-scoped) holding unreadable data that has no backup copy.
// save() refuses to overwrite them.
const blockedKeys = new Set<string>();

export const SAVE_BLOCKED_MESSAGE =
  'AppData save blocked: saved data is unreadable and could not be backed up';

function quarantineCorrupt(raw: string): void {
  try {
    localStorage.setItem(STORAGE_KEYS.appDataCorrupt, raw);
  } catch {
    // Quota etc. The read-back below decides whether a copy exists.
  }
  // Read back: an older corrupt copy surviving a failed write does not count.
  if (localStorage.getItem(STORAGE_KEYS.appDataCorrupt) === raw) {
    blockedKeys.delete(STORAGE_KEYS.appData);
  } else {
    blockedKeys.add(STORAGE_KEYS.appData);
  }
}

function assertNotBlocked(): void {
  if (blockedKeys.has(STORAGE_KEYS.appData)) throw new Error(SAVE_BLOCKED_MESSAGE);
}

/**
 * Persistence boundary for `AppData`. When the vault is unlocked, every
 * read/write here round-trips through AES-GCM — callers always see plaintext.
 * Do not add a second persistence path that writes to `ptnotes.appData`
 * outside this module; see docs/invariants.md#vault-and-at-rest-encryption.
 */
export const dataRepository = {
  async load(): Promise<AppData | null> {
    const raw = safeLocalStorage.getItem(STORAGE_KEYS.appData);
    if (!raw) {
      blockedKeys.delete(STORAGE_KEYS.appData);
      return null;
    }

    try {
      let json: string;
      if (looksLikeEnvelope(raw)) {
        if (!vault.isUnlocked()) return null;
        json = await vault.decryptUtf8(raw);
      } else {
        json = raw;
      }
      const parsed = JSON.parse(json);
      const migrated = migrate(parsed);
      const result = AppDataSchema.safeParse(migrated);
      if (!result.success) {
        if (import.meta.env.DEV) {
          console.error(
            '[DataRepository] AppData failed schema validation — quarantining corrupt data',
            result.error,
          );
        }
        quarantineCorrupt(raw);
        return null;
      }
      blockedKeys.delete(STORAGE_KEYS.appData);
      return result.data;
    } catch (e) {
      if (import.meta.env.DEV) {
        console.error('[DataRepository] Failed to load AppData — quarantining corrupt data', e);
      }
      quarantineCorrupt(raw);
      return null;
    }
  },

  async save(data: AppData): Promise<void> {
    assertNotBlocked();
    if (vault.isTwoTabConflict()) {
      throw new Error(
        'vault: open in another tab — save blocked to prevent plaintext overwriting encrypted data',
      );
    }
    const json = JSON.stringify(data);
    // AES-GCM + base64 adds ~37% overhead; cap plaintext to keep the
    // encrypted envelope safely under the 5 MB safeStorage guard.
    if (vault.isUnlocked() && new Blob([json]).size > 3.5 * 1024 * 1024) {
      throw new Error(
        'AppData exceeds 3.5 MB plaintext limit; encryption overhead would exceed localStorage quota',
      );
    }
    const out = vault.isUnlocked() ? await vault.encryptUtf8(json) : json;
    assertNotBlocked(); // a load() may have failed while we were encrypting
    safeLocalStorage.setItem(STORAGE_KEYS.appData, out);
  },

  clear(): void {
    safeLocalStorage.removeItem(STORAGE_KEYS.appData);
    blockedKeys.delete(STORAGE_KEYS.appData);
  },

  isSaveBlocked(): boolean {
    return blockedKeys.has(STORAGE_KEYS.appData);
  },

  /** Only for a deliberate user reset: lets the next save() replace the unreadable original. */
  unblockSave(): void {
    blockedKeys.delete(STORAGE_KEYS.appData);
  },

  /** The stored string exactly as it is (possibly an encrypted envelope), for download. */
  getRaw(): string | null {
    return localStorage.getItem(STORAGE_KEYS.appData);
  },

  hasCorruptData(): boolean {
    return safeLocalStorage.getItem(STORAGE_KEYS.appDataCorrupt) !== null;
  },

  clearCorruptData(): void {
    safeLocalStorage.removeItem(STORAGE_KEYS.appDataCorrupt);
  },
};
