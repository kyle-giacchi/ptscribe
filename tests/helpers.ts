import { expect, type Page } from '@playwright/test';

// sha256('112233') — the published demo access code. The gate is obscurity-only
// (real enforcement is the Worker's x-ptscribe-key header), so seeding the hash
// is the legitimate way to skip the Landing code prompt in a test.
const GATE_HASH = 'e0bc60c82713f64ef8a57c0c40d02ce24fd0141d5cc3086259c19b1e62a62bea';

/** Stub every AI/network endpoint the session might touch. */
export async function stubNetwork(page: Page): Promise<void> {
  await page.route('**/api/generate', (route) =>
    route.fulfill({
      json: {
        text: JSON.stringify({
          subjective: 'Reports right shoulder pain with overhead reach.',
          objective: 'AROM limited in flexion. Tenderness over supraspinatus.',
          assessment: 'Rotator cuff strain, improving.',
          plan: 'Continue strengthening; reassess in one week.',
        }),
      },
    }),
  );
  await page.route('**/api/transcribe', (route) => route.fulfill({ json: { text: '' } }));
  // `npm run dev` runs only Vite (not the Worker on :8787), so model fetches would
  // hang on ECONNREFUSED and keep the setup-check spinner busy. Fail them fast.
  await page.route('**/api/model/**', (route) => route.fulfill({ status: 404, body: '' }));
}

/** Boot fresh, clear the access + setup-check gates, and land on the demo session's record tab. */
export async function openDemoSession(page: Page): Promise<void> {
  await page.goto('/');
  await page.evaluate((hash) => {
    localStorage.clear();
    localStorage.setItem('ptnotes.gate', hash);
  }, GATE_HASH);

  await page.goto('/sessions/demo-session');

  // First run routes to /setup-check. Take the explicit "Continue to recording"
  // button (SPA nav — no reload, so the demo "Welcome back" prompt does not appear).
  const cont = page.getByRole('button', { name: 'Continue to recording' });
  await expect(cont).toBeVisible({ timeout: 20_000 });
  await cont.click();
}

/** Generate a note from the current transcript, confirming the first-run PHI dialog. */
export async function generateNote(page: Page): Promise<void> {
  const generate = page.getByRole('button', { name: 'Generate', exact: true });
  await expect(generate).toBeEnabled({ timeout: 15_000 });
  await generate.click();

  const phi = page.getByRole('dialog', { name: 'Send transcript to Anthropic?' });
  await expect(phi).toBeVisible();
  await phi.getByRole('button', { name: 'I confirm' }).click();
  await expect(phi).toBeHidden();

  // The "last generated …" indicator only renders once a note exists.
  await expect(page.getByText(/last generated/i)).toBeVisible({ timeout: 15_000 });
}
