// The journey of the getting-started guide that Help reopens: hiding it on Home is a setting of
// the whole installation, which every Home journey reads, so it runs in the account project.
// journey-order.spec.ts runs it after the journeys before it; it logs in with the password they
// leave, and puts the guide back, shown, whatever step fails.
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

import type { Page } from '@playwright/test';

const GETTING_STARTED = 'Getting started';
const HIDE = 'Hide the guide';
const REOPEN = 'Reopen the guide';
const STEPS = [
  'Install the app on your phone (optional)',
  'Validate at least one event type',
  'Add at least one player',
  'Request a backtest and copy the prompt',
  'Paste and save the result',
  'Look at the first profile',
];

/** The step `label` as a pattern: its state, written, then its label. */
function stepPattern(label: string): RegExp {
  const escaped = label.replaceAll(/[()]/gu, String.raw`\$&`);
  return new RegExp(`^(?:Done|To do)${escaped}`, 'u');
}

/** Reopens the guide from Help when it is hidden, so that the account keeps it shown. */
async function putBack(page: Page): Promise<void> {
  await page.goto('/help');
  // Wait for Help itself, so that a login that failed is reported as such, not as a missing button.
  await expect(page.getByRole('heading', { level: 1, name: 'Help' })).toBeVisible();
  const reopen = page.getByRole('button', { name: REOPEN });
  if (!(await reopen.isEnabled())) {
    return;
  }
  await reopen.click();
  await expect(page.getByText('The guide shows again on Home.')).toBeVisible();
}

/** Declares the journey of the guide that Help reopens, in journey-order.spec.ts. */
export function helpGuide(): void {
  test.describe('the guide that Help reopens', () => {
    test.beforeEach(async ({ page }) => {
      await logInAsOwner(page);
    });

    test.afterEach(async ({ page }) => {
      await putBack(page);
    });

    test('[IHM-53] hides the guide on Home, then reopens it from Help, and Home shows it again with its steps', async ({
      page,
    }) => {
      await expect(page.getByRole('heading', { level: 2, name: GETTING_STARTED })).toBeVisible();
      await page.getByRole('button', { name: HIDE }).click();
      await expect(page.getByRole('heading', { level: 2, name: GETTING_STARTED })).toBeHidden();

      await page.goto('/help');
      await expect(page.getByRole('button', { name: REOPEN })).toBeEnabled();
      await page.getByRole('button', { name: REOPEN }).click();

      await expect(page.getByText('The guide shows again on Home.')).toBeVisible();
      await expect(page.getByRole('button', { name: REOPEN })).toBeDisabled();
      await page.getByRole('link', { name: 'Go to Home' }).click();

      await expect(page).toHaveURL('/');
      await expect(page.getByRole('heading', { level: 2, name: GETTING_STARTED })).toBeVisible();
      for (const step of STEPS) {
        await expect(
          page.getByRole('listitem').filter({ hasText: stepPattern(step) }),
        ).toBeVisible();
      }
      await expect(page.getByRole('button', { name: HIDE })).toBeVisible();
    });
  });
}
