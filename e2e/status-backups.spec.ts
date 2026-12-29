import { expect, test } from './fixtures/test';

const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const DOWNLOADS = [
  ['Download the full export', '/api/exports/full'],
  ['Download the players', '/api/exports/players'],
  ['Download the events', '/api/exports/events'],
  ['Download the cases', '/api/exports/cases'],
  ['Download the profiles', '/api/exports/profiles'],
] as const;

// On the shared server, this journey asserts no backup, no date, no reminder and no restore,
// states of the whole installation that other journeys share, and never downloads the full
// export, which would close the reminder of all of them.
test.describe('the backups, the exports and the last restore of the app status', () => {
  test('[TRV-46] [TRV-52] [TRV-56] [IHM-58] [IHM-70] shows the three sections, downloads a spreadsheet export under the warning without leaving the screen, and disables the downloads offline', async ({
    page,
  }) => {
    await page.goto('/status');
    const main = page.getByRole('main');
    for (const name of ['Backups', 'Exports', 'Last restore']) {
      await expect(main.getByRole('heading', { level: 2, name, exact: true })).toBeVisible();
    }
    await expect(
      main.getByText(
        'An export holds all your data: keep it in a private place. It also keeps an event that you withdraw later: delete your earlier exports yourself.',
      ),
    ).toBeVisible();
    for (const [name, address] of DOWNLOADS) {
      await expect(main.getByRole('link', { name })).toHaveAttribute('href', address);
    }

    const downloading = page.waitForEvent('download');
    await main.getByRole('link', { name: 'Download the players' }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe('players.csv');
    await expect(page).toHaveURL(/\/status$/u);
    await expect(main.getByRole('heading', { level: 2, name: 'Exports' })).toBeVisible();

    await page.context().setOffline(true);
    for (const [name] of DOWNLOADS) {
      const button = main.getByRole('button', { name });
      await expect(button).toBeDisabled();
      await expect(button).toHaveAccessibleDescription(OFFLINE_REASON);
    }
    await expect(main.getByRole('link', { name: /^Download the /u })).toHaveCount(0);
    await page.context().setOffline(false);
  });
});
