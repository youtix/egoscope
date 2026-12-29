import { expect, test } from './fixtures/test';

// The scenario of the shared world whose invented player, Ansel Varga, has an established
// mapping to the stats source, so that the screen offers their whole history.
const PROFILED_PLAYER = 'profiled-player';
const ANSEL = 'Ansel Varga';
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';

// This journey only reads: it never presses the button, which would queue reads of the stats
// source on the shared server. It asserts no game and no season, which depend on the server's
// date and on what the other journeys seeded.
test.describe('the refetch of the app status', () => {
  test('[STA-44] [IHM-58] [IHM-70] prepares the refetch of the whole history of one player, which waits for the network and keeps the choice', async ({
    page,
  }) => {
    const seeded = await page.request.post('/api/test/seed', {
      data: { scenarios: [PROFILED_PLAYER] },
    });
    expect(seeded.ok()).toBe(true);
    await page.goto('/status');

    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { level: 2, name: 'Refetch statistics' })).toBeVisible();
    const history = main
      .getByRole('radiogroup', { name: 'What to refetch' })
      .getByRole('radio', { name: 'The whole history of one player' });
    await history.check();
    const players = main.getByRole('combobox', { name: 'Player', exact: true });
    const [chosen = ANSEL] = await players.selectOption({ label: ANSEL });
    const submit = main.getByRole('button', { name: 'Refetch the statistics' });
    await expect(submit).toBeEnabled();

    await page.context().setOffline(true);

    await expect(submit).toBeDisabled();
    await expect(submit).toHaveAccessibleDescription(OFFLINE_REASON);
    await expect(history).toBeChecked();
    await expect(players).toHaveValue(chosen);

    await page.context().setOffline(false);

    await expect(submit).toBeEnabled();
    await expect(players).toHaveValue(chosen);
  });
});
