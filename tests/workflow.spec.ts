import { test, expect, type Page } from '@playwright/test';
import { generateNote, openDemoSession, stubNetwork } from './helpers';

// End-to-end coverage for the headline session surface, driven entirely through
// the UI with no microphone and no real AI. recording.spec.ts covers the microphone.
//
// How the dependencies are removed:
//  - Demo mode is ON by default under `npm run dev`, so the app auto-unlocks the
//    vault and seeds a demo patient + empty draft session (no login/wizard).
//  - The access gate is a client-side sha256 obscurity check; we pre-seed its
//    stored hash so the Landing code prompt is skipped.
//  - The record tab's "Write note manually" tile reaches the Review tab without
//    a microphone, and `/api/*` is stubbed so nothing hits the network.
//
// This exercises the real entry → access gate → setup-check → demo-bootstrap →
// session-mount → Review chain (which is easy to break and had no E2E coverage)
// and the note-staleness detection that recently landed.

const TRANSCRIPT = 'Patient reports right shoulder pain, worse with overhead reach.';
const EDITOR_PLACEHOLDER = 'Speak while recording, paste in a transcript, or type freely.';

/**
 * Boot fresh, clear the access + setup-check gates, and reach the Review tab of
 * the demo session with a blank note (via "Write note manually"). Leaves the
 * page showing the editable transcript.
 */
async function reachBlankReview(page: Page): Promise<void> {
  await openDemoSession(page);

  // Skip recording → Review tab with an empty, editable transcript.
  const skip = page.getByRole('button', { name: 'Write note manually' });
  await expect(skip).toBeVisible({ timeout: 15_000 });
  await skip.click();

  await expect(page.getByPlaceholder(EDITOR_PLACEHOLDER)).toBeVisible({ timeout: 15_000 });
}

test('headline session surface is reachable with a blank, editable note', async ({ page }) => {
  await stubNetwork(page);
  await reachBlankReview(page);

  // The clinician can type a transcript by hand…
  await expect(page.getByPlaceholder(EDITOR_PLACEHOLDER)).toBeVisible();
  // …and the note-generation control is present.
  await expect(page.getByRole('button', { name: 'Generate', exact: true })).toBeVisible();
});

test('editing the transcript after generating marks the note stale', async ({ page }) => {
  await stubNetwork(page);
  await reachBlankReview(page);

  // The empty-state textarea flips to a read-only formatted view once the
  // transcript is non-empty, so type once, then re-open it via "Edit"
  // (which pins edit mode) and blur to commit through patchSession → encrypted save.
  await page.getByPlaceholder(EDITOR_PLACEHOLDER).fill(TRANSCRIPT);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByPlaceholder(EDITOR_PLACEHOLDER);
  await expect(editor).toBeVisible();
  await editor.fill(TRANSCRIPT);
  await editor.blur();

  // Generate a note from the committed transcript (stubbed response).
  await generateNote(page);

  // Edit the transcript so it no longer matches the generated note, then commit.
  const editor2 = page.getByPlaceholder(EDITOR_PLACEHOLDER);
  await expect(editor2).toBeVisible();
  await editor2.fill(TRANSCRIPT + ' Also reports improved sleep.');
  await editor2.blur();

  // The note is now out of sync with its inputs → the stale banner is shown.
  const staleBanner = page.getByText(/generated from an earlier version of the transcript/i);
  await expect(staleBanner).toBeVisible({ timeout: 15_000 });
});
