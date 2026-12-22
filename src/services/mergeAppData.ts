import type { AppData } from '@/types';

/**
 * Three-way merge for two tabs sharing one stored AppData. `base` is what this
 * tab last knew was stored, `local` its current state, `remote` what another tab
 * just wrote. Local changes are detected by identity against `base` (state is
 * updated immutably); `remote` is freshly parsed, so its identity means nothing.
 */
export function mergeAppData(base: AppData, local: AppData, remote: AppData): AppData {
  return {
    version: remote.version,
    lastModified: Math.max(local.lastModified, remote.lastModified),
    tenantId: local.tenantId !== base.tenantId ? local.tenantId : remote.tenantId,
    clinician: mergeKeys(base.clinician, local.clinician, remote.clinician),
    settings: mergeKeys(base.settings, local.settings, remote.settings),
    patients: mergeList(base.patients, local.patients, remote.patients),
    sessions: mergeList(base.sessions, local.sessions, remote.sessions),
    notes: mergeList(base.notes, local.notes, remote.notes),
    templates: mergeList(base.templates, local.templates, remote.templates),
    exercises: mergeList(base.exercises, local.exercises, remote.exercises),
    plans: mergeList(base.plans, local.plans, remote.plans),
    measurements: mergeList(base.measurements, local.measurements, remote.measurements),
  };
}

/** Remote, overridden by every key that local changed (or removed). */
function mergeKeys<T extends object>(base: T, local: T, remote: T): T {
  const out = { ...remote };
  for (const key of Object.keys({ ...base, ...local }) as (keyof T)[]) {
    if (local[key] === base[key]) continue;
    if (key in local) out[key] = local[key];
    else delete out[key];
  }
  return out;
}

function mergeList<T extends { id: string }>(base: T[], local: T[], remote: T[]): T[] {
  if (local === base) return remote;
  const baseById = new Map(base.map((item) => [item.id, item]));
  const localById = new Map(local.map((item) => [item.id, item]));
  const remoteIds = new Set(remote.map((item) => item.id));
  const merged = remote.flatMap((theirs) => {
    const was = baseById.get(theirs.id);
    const mine = localById.get(theirs.id);
    if (!mine) return was ? [] : [theirs]; // deleted here, or added there
    if (mine === was) return [theirs];
    return [was ? mergeKeys(was, mine, theirs) : mine];
  });
  // Added here, or edited here but deleted there: keep, never lose clinical text.
  return merged.concat(
    local.filter((mine) => !remoteIds.has(mine.id) && mine !== baseById.get(mine.id)),
  );
}
