// The journey of the "Backtest in progress" banner of Home (IHM-40, CL-IHM-13), which runs in
// the account project because "Later" hides the banner for the whole installation, and no
// instance isolates that. It leaves the banner hidden: the app has no way to undo "Later", so
// a later journey of this project that needs the banner makes its own copy after moving the
// server's clock forward. The exact count, the choice of the most recent request and the
// return at the next copy are proved against a database in src/lib/backtests/ and in
// src/app/(app)/in-progress-banner.test.tsx, not here.
import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

/** Declares the journey of the banner, in journey-order.spec.ts. */
export function inProgressBanner(): void {
  test.describe('the backtest in progress banner', () => {
    test('[IHM-40] [CL-IHM-13] [IMP-01] names the request copied last, opens it to paste its result, and is hidden on every device by "Later"', async ({
      page,
      browser,
      accessibility,
      instance,
    }) => {
      const { second } = await instance.seed('own-copied-requests');
      await logInAsOwner(page);

      const banner = page.getByRole('status').filter({ hasText: 'Backtest in progress' });
      await expect(banner).toContainText(second.player.name);
      await expect(banner).toContainText('other request');
      await banner.getByRole('link', { name: 'Paste result' }).click();
      await expect(page).toHaveURL(`/backtests/${String(second.request.id)}/import`);
      await page.goto('/');
      await expect(banner).toContainText(second.player.name);

      const later = page.getByRole('button', { name: 'Later' });
      try {
        await expect(later).toBeEnabled({ timeout: 5000 });
      } catch (error) {
        const buttons = await page
          .getByRole('button')
          .evaluateAll((all) => all.map((button) => button.outerHTML));
        const statuses = await page
          .getByRole('status')
          .evaluateAll((all) => all.map((status) => status.outerHTML));
        const snapshot = await page.getByRole('main').ariaSnapshot();
        throw new Error(
          `The banner offers no enabled "Later" button.\nButtons: ${JSON.stringify(buttons)}\nStatuses: ${JSON.stringify(statuses)}\nPage: ${snapshot}`,
          { cause: error },
        );
      }
      await later.click();

      await expect(
        page.getByRole('status').filter({ hasText: 'Backtest in progress' }),
      ).toHaveCount(0);
      // Another device reads the same stored state.
      const another = await browser.newContext();
      const anotherPage = await another.newPage();
      await accessibility.watch(anotherPage);
      await logInAsOwner(anotherPage);
      await expect(anotherPage.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
      await expect(
        anotherPage.getByRole('status').filter({ hasText: 'Backtest in progress' }),
      ).toHaveCount(0);
      await another.close();
      // The banner stays hidden after this journey: "Later" has no undo.
    });
  });
}
