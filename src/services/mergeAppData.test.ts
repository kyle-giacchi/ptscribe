import { describe, expect, it } from 'vitest';
import { mergeAppData } from './mergeAppData';
import { defaultAppData } from '@/schemas';
import type { AppData, Patient } from '@/types';

const patient = (id: string, extra: Partial<Patient> = {}): Patient => ({
  id,
  firstName: id,
  lastName: '',
  status: 'active',
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});

const withPatients = (data: AppData, patients: Patient[]): AppData => ({ ...data, patients });
/** What another tab's write looks like after load(): equal content, all-new identities. */
const reparse = (data: AppData): AppData => structuredClone(data);
const ids = (data: AppData) => data.patients.map((p) => p.id);

describe('mergeAppData', () => {
  const base = withPatients(defaultAppData(), [patient('a'), patient('b')]);
  const [a, b] = base.patients;

  it('takes remote for slices untouched locally, even when local has other changes', () => {
    const local = { ...base, clinician: { ...base.clinician, name: 'local' } };
    const remote = withPatients(reparse(base), [patient('a', { firstName: 'remote' })]);

    const out = mergeAppData(base, local, remote);

    expect(out.patients).toBe(remote.patients);
    expect(out.clinician.name).toBe('local');
  });

  it('merges object slices per top-level key', () => {
    const local = {
      ...base,
      clinician: { ...base.clinician, name: 'local' },
      settings: { ...base.settings, retention: { autoDeleteAudioAfterDays: 30 } },
    };
    const remote = reparse(base);
    remote.clinician.credentials = 'DPT';
    remote.settings.ui.theme = 'dark';

    const out = mergeAppData(base, local, remote);

    expect(out.clinician).toEqual({ name: 'local', credentials: 'DPT' });
    expect(out.settings.retention.autoDeleteAudioAfterDays).toBe(30);
    expect(out.settings.ui.theme).toBe('dark');
  });

  it('keeps additions from both sides, remote order first, without duplicates', () => {
    const local = withPatients(base, [patient('mine'), a, b]);
    const remote = withPatients(reparse(base), [b, patient('theirs'), a]);

    expect(ids(mergeAppData(base, local, remote))).toEqual(['b', 'theirs', 'a', 'mine']);
  });

  it('honours deletions from both sides', () => {
    const local = withPatients(base, [b]);
    const remote = withPatients(reparse(base), [patient('a')]);

    // 'a' deleted here stays deleted; 'b' untouched here but deleted there is gone.
    expect(ids(mergeAppData(base, local, remote))).toEqual([]);
  });

  it('merges a locally changed item per field onto the remote version', () => {
    const local = withPatients(base, [{ ...a, firstName: 'local' }, b]);
    const remote = withPatients(reparse(base), [
      patient('a', { lastName: 'remote' }),
      patient('b', { lastName: 'remote-b' }),
    ]);

    const out = mergeAppData(base, local, remote);

    expect(out.patients[0]).toMatchObject({ firstName: 'local', lastName: 'remote' });
    expect(out.patients[1].lastName).toBe('remote-b');
  });

  it('keeps a locally edited item whole when remote deleted it', () => {
    const edited = { ...a, firstName: 'edited' };
    const local = withPatients(base, [edited, b]);
    const remote = withPatients(reparse(base), [patient('b')]);

    expect(mergeAppData(base, local, remote).patients).toEqual([patient('b'), edited]);
  });

  it('applies a locally removed optional field', () => {
    const withDx = withPatients(base, [patient('a', { primaryDiagnosis: 'x' })]);
    const local = withPatients(withDx, [patient('a')]);

    const out = mergeAppData(withDx, local, reparse(withDx));

    expect(out.patients[0]).not.toHaveProperty('primaryDiagnosis');
  });
});
