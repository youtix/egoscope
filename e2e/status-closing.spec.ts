import { expect, test } from './fixtures/test';

import type { Page } from '@playwright/test';

// The screen as a whole, on the shared server: what TRV-46 asks, on one screen and in order,
// and every action of IHM-70 offline together. These journeys submit nothing, download nothing
// and change nothing. They assert no number, no date, no status, no incident, no backup, no
// result of a run and no empty state, which are states of the whole installation: the
// incidents, the quotas, the backups and the last restore count by their heading alone.

// The scenario of the shared world whose invented player has an established mapping to the
// stats source, so that "Refetch statistics" has a player to offer and shows its form.
const PROFILED_PLAYER = 'profiled-player';
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';

const HEADINGS = [
  'Scheduled tasks',
  'Task trigger',
  'Services',
  'Open incidents',
  'Pending work',
  'Run a task',
  'Refetch statistics',
  'Installation check',
  'Quotas',
  'Storage',
  'Backups',
  'Exports',
  'Last restore',
];

// Every heading of level 2 again, each with one thing that its section always shows between it
// and the next one: the snapshot matches its lines in their order, whatever stands between them.
const SECTIONS = `
  - heading "Scheduled tasks" [level=2]
  - list:
    - listitem:
      - heading "Data purge" [level=3]
  - heading "Task trigger" [level=2]
  - term: Runtime cache
  - heading "Services" [level=2]
  - list:
    - listitem: /^Database/
  - heading "Open incidents" [level=2]
  - heading "Pending work" [level=2]
  - heading "Backtest requests to do" [level=3]
  - heading "Run a task" [level=2]
  - heading "Refetch statistics" [level=2]
  - heading "Installation check" [level=2]
  - heading "Quotas" [level=2]
  - heading "Storage" [level=2]
  - term: Database volume
  - heading "Backups" [level=2]
  - heading "Exports" [level=2]
  - paragraph: "An export holds all your data: keep it in a private place. It also keeps an event that you withdraw later: delete your earlier exports yourself."
  - heading "Last restore" [level=2]
`;

const SUBMITS = ['Run now', 'Refetch the statistics', 'Check installation'];
const DOWNLOADS = [
  'Download the full export',
  'Download the players',
  'Download the events',
  'Download the cases',
  'Download the profiles',
];

/** Opens the app status from the More menu, as the owner does, with a player to refetch. */
async function openStatus(page: Page): Promise<void> {
  const seeded = await page.request.post('/api/test/seed', {
    data: { scenarios: [PROFILED_PLAYER] },
  });
  expect(seeded.ok()).toBe(true);
  await page.goto('/more');
  await page.getByRole('link', { name: 'App status' }).click();
  await expect(page).toHaveURL(/\/status$/u);
  await expect(page.getByRole('heading', { level: 1, name: 'App status' })).toBeVisible();
}

test.describe('the whole app status', () => {
  test('[TRV-46] shows on one screen, in order and each in its section, the tasks, the services, the open incidents, the pending work, the quotas, the volume of the database, the backups and the exports', async ({
    page,
  }) => {
    await openStatus(page);

    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { level: 2 })).toHaveText(HEADINGS);
    await expect(main).toMatchAriaSnapshot(SECTIONS);
  });

  test('[IHM-70] [IHM-58] disables every action offline, each with its reason, leaves no other button that starts something, and gives each back online', async ({
    page,
  }) => {
    await openStatus(page);
    const main = page.getByRole('main');
    const disabled = main.getByRole('button', { disabled: true });
    /** Each action as it is online: the buttons enabled, the downloads as links. */
    const expectAvailable = async () => {
      for (const name of SUBMITS) {
        await expect(main.getByRole('button', { name, exact: true })).toBeEnabled();
      }
      for (const name of DOWNLOADS) {
        await expect(main.getByRole('link', { name, exact: true })).toBeVisible();
      }
      await expect(disabled).toHaveCount(0);
    };
    await expectAvailable();

    await page.context().setOffline(true);

    await expect(disabled).toHaveText([...SUBMITS, ...DOWNLOADS]);
    for (const name of [...SUBMITS, ...DOWNLOADS]) {
      const button = main.getByRole('button', { name, exact: true });
      await expect(button).toBeDisabled();
      await expect(button).toHaveAccessibleDescription(OFFLINE_REASON);
    }
    await expect(main.getByRole('link', { name: /^Download the /u })).toHaveCount(0);
    // Every button left only opens the definition of a term, which the page already holds.
    const left = await main.getByRole('button', { disabled: false }).all();
    for (const button of left) {
      await expect(button).toHaveAttribute('popovertarget', /./u);
    }

    await page.context().setOffline(false);

    await expectAvailable();
  });
});
