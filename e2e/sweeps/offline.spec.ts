import { expect, test } from '../fixtures/sweep-test';
import {
  cutConnection,
  expectOfflineScreen,
  formsOffline,
  OFFLINE_REASON,
  openWithWorker,
  visitWhole,
  waitForCopy,
} from './assert-states';
import { WATCHED_ASSERTION_MS } from './crawl';
import { LOT_1_ROUTES } from './routes';

import type { Lot1Route } from './routes';

// The accessibility watch reads the parameters screen, the longest, several times in its test:
// three times Playwright's thirty seconds, as in scope.spec.ts.
const ROUTE_TEST_MS = 90_000;
// The two status changes that a paused player offers, and the button that confirms each.
const STATUS_CHANGES = [
  { open: 'Reactivate', confirm: 'Confirm the reactivation' },
  { open: 'Withdraw', confirm: 'Confirm the withdrawal' },
];

test.describe('the Lot 1 routes offline', () => {
  test.describe.configure({ timeout: ROUTE_TEST_MS });

  for (const route of LOT_1_ROUTES) {
    test(`[IHM-58] [IHM-57] without a connection, disables with the reason each form of "${route.heading}" at ${route.address}, and shows the last copy of the screen or says that it is not available offline`, async ({
      page,
      instance,
    }) => {
      await openWithWorker(page, route);
      const { address } = await visitWhole(page, instance.seed, route);
      await waitForCopy(page, route, address);

      await cutConnection(page);

      await expect
        .poll(async () => {
          const { problems } = await formsOffline(page.getByRole('main'));
          return problems;
        })
        .toStrictEqual([]);

      await expectOfflineScreen(page, route, address);
    });
  }
});

test.describe('a player of the test offline', () => {
  test('[IHM-58] opens each status dialog of a paused player without a connection, with its confirmation disabled and its reason', async ({
    page,
    instance,
  }) => {
    const { player } = await instance.seed('own-player-with-cases');
    await visitWhole(page, instance.seed, {
      name: 'player',
      heading: 'Player page',
      address: `/players/${player.id}`,
    });
    await cutConnection(page);

    for (const { open, confirm } of STATUS_CHANGES) {
      await page.getByRole('button', { name: open, exact: true }).click();

      const dialog = page.getByRole('dialog');
      const button = dialog.getByRole('button', { name: confirm, exact: true });
      await expect(button).toBeDisabled();
      await expect(button).toHaveAccessibleDescription(OFFLINE_REASON);
      expect(await formsOffline(dialog)).toStrictEqual({ problems: [], met: [confirm] });

      await dialog.getByRole('button', { name: 'Keep his status', exact: true }).click();
      await expect(dialog).toBeHidden();
    }
  });

  test('[IHM-58] keeps what was typed through a cut of the connection, and sends nothing when it returns', async ({
    page,
    instance,
  }) => {
    const { player } = await instance.seed('own-player-with-cases');
    const typed = `${player.name} typed`;
    const editPlayer: Lot1Route = {
      name: 'editPlayer',
      heading: 'Edit identity',
      address: `/players/${player.id}/edit`,
    };
    await openWithWorker(page, editPlayer);
    await visitWhole(page, instance.seed, editPlayer);
    const name = page.getByRole('textbox', { name: 'Name', exact: true });
    const save = page.getByRole('button', { name: 'Save the identity', exact: true });
    await name.fill(typed);

    // Every request from the cut on, those of the worker included.
    const sent: string[] = [];
    page.context().on('request', (request) => {
      sent.push(`${request.method()} ${new URL(request.url()).pathname}`);
    });
    await cutConnection(page);

    await expect(name).toHaveValue(typed);
    await expect(save).toBeDisabled();
    await expect(save).toHaveAccessibleDescription(OFFLINE_REASON);
    // The screen holds other forms, such as that of the stats-source mapping.
    const { problems, met } = await formsOffline(page.getByRole('main'));
    expect(problems).toStrictEqual([]);
    expect(met).toContain('Save the identity');
    // The key that sends a form with an active button.
    await name.press('Enter');

    const contacted = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/health',
    );
    await page.context().setOffline(false);
    await contacted;

    await expect(save).toBeEnabled({ timeout: WATCHED_ASSERTION_MS });
    await expect(name).toHaveValue(typed);
    expect(sent).toContain('GET /api/health');
    expect(sent.filter((request) => !request.startsWith('GET '))).toStrictEqual([]);

    // The stored name, which the typed one never replaced.
    await page.reload();
    await expect(name).toHaveValue(player.name);
  });
});
