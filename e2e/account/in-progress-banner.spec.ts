// The journey of the "Backtest in progress" banner of Home (IHM-40, CL-IHM-13), which runs in
// the account project because "Later" hides the banner for the whole installation, and no
// instance isolates that. Its first test leaves the banner shown, its second hides it, and
// the banner stays hidden after this journey: the app has no way to undo "Later", so a later
// journey of this project that needs the banner makes its own copy after moving the server's
// clock forward. The exact count, the choice of the most recent request and the return at the
// next copy are proved against a database in src/app/(app)/in-progress-banner.test.tsx, not
// here.
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

import type { Page } from '@playwright/test';

/** The banner of Home, whose text starts with "Backtest in progress". */
const bannerOf = (page: Page) =>
  page.getByRole('status').filter({ hasText: 'Backtest in progress' });

/** Declares the journey of the banner, in journey-order.spec.ts. */
export function inProgressBanner(): void {
  test.describe('the backtest in progress banner', () => {
    test('[IHM-40] [CL-IHM-13] [IMP-01] names the request copied last, with the others in progress, and opens it to paste its result', async ({
      page,
      instance,
    }) => {
      const { second } = await instance.seed('own-copied-requests');
      await logInAsOwner(page);

      const banner = bannerOf(page);
      await expect(banner).toContainText(second.player.name);
      await expect(banner).toContainText('other request');
      await banner.getByRole('link', { name: 'Paste result' }).click();

      await expect(page).toHaveURL(`/backtests/${String(second.request.id)}/import`);
    });

    test('[IHM-40] [CL-IHM-13] hides the banner on every device with "Later"', async ({
      page,
      browser,
      accessibility,
      instance,
    }) => {
      const { second } = await instance.seed('own-copied-requests');
      await logInAsOwner(page);
      await expect(bannerOf(page)).toContainText(second.player.name);

      await page.getByRole('button', { name: 'Later' }).click();

      await expect(bannerOf(page)).toHaveCount(0);
      // Another device reads the same stored state.
      const another = await browser.newContext();
      const anotherPage = await another.newPage();
      await accessibility.watch(anotherPage);
      await logInAsOwner(anotherPage);
      await expect(anotherPage.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
      await expect(bannerOf(anotherPage)).toHaveCount(0);
      await another.close();
    });
  });
}
