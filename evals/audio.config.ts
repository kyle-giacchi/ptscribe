import config from './playwright.config';

// Separate from the evals because it overwrites the recordings.
export default { ...config, projects: [{ name: 'audio', testMatch: 'audio.spec.ts' }] };
