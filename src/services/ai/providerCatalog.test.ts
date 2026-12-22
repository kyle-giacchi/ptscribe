import { describe, expect, it } from 'vitest';
import { currentModelId, defaultModelFor } from './providerCatalog';
import { getProvider } from '../../../worker/providers';

describe('currentModelId', () => {
  it('maps retired Gemini ids to ones the Worker accepts', () => {
    const accepted = getProvider('google')!.models.map((m) => m.id);
    for (const id of ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.0-flash']) {
      expect(accepted).toContain(currentModelId(id));
    }
    expect(accepted).toContain(defaultModelFor('google'));
  });

  it('leaves other ids alone', () => {
    expect(currentModelId('claude-sonnet-4-6')).toBe('claude-sonnet-4-6');
  });
});
