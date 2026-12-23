import { defineConfig } from '@playwright/test';

// Projects are the local Whisper models to compare. The first is the one the app ships.
const model = (name: string) => ({
  name,
  testMatch: 'eval.spec.ts',
  metadata: { model: `Xenova/whisper-${name}` },
});

export default defineConfig({
  testDir: '.',
  workers: 1, // visits are timed, so nothing else may run alongside
  timeout: 15 * 60_000, // the first run downloads the models
  reporter: 'list',
  webServer: {
    // The port is part of the origin that owns the browser's model cache.
    command: 'npm run dev -- --port 8092 --strictPort',
    cwd: '..',
    url: 'http://localhost:8092/evals/index.html',
    reuseExistingServer: false,
    timeout: 120_000,
  },
  projects: [model('tiny.en'), model('base.en'), model('small.en')],
});
