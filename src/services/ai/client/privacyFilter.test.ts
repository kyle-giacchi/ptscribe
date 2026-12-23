import { AppDataSchema, defaultAppData } from '@/schemas';
import { PRIVACY_FILTER_MODEL, resolvePiiModel } from './privacyFilter';

describe('retired PII model', () => {
  it('still loads saved data and falls back to the default', () => {
    const data = defaultAppData();
    const saved = {
      ...data,
      settings: {
        ...data.settings,
        session: { ...data.settings.session, piiModel: 'openai/privacy-filter' },
      },
    };
    expect(AppDataSchema.parse(saved).settings.session.piiModel).toBeUndefined();
    expect(resolvePiiModel('openai/privacy-filter')).toBe(PRIVACY_FILTER_MODEL);
    expect(resolvePiiModel('Xenova/bert-base-NER')).toBe('Xenova/bert-base-NER');
  });
});
