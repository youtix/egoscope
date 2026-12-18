import { expect, test } from '../fixtures/test';

const PRESENTATION =
  'Egoscope measures how followed players played after public events. It does not predict games or give betting advice.';
const INSTALL = 'Install the app on your phone (optional)';
const VALIDATE = 'Validate at least one event type';
const ADD_PLAYER = 'Add at least one player';
const REQUEST = 'Request a backtest and copy the prompt';
const SAVE_RESULT = 'Paste and save the result';
const PROFILE = 'Look at the first profile';

test.describe('Home on a first start', () => {
  // The reference data alone, the nine candidate types, none validated, and no followed
  // player. This spec seeds no scenario and changes nothing: it never hides the guide.
  test.beforeEach(async ({ request }) => {
    const answer = await request.post('/api/test/seed', { data: { scenarios: [] } });
    expect(answer.ok()).toBe(true);
  });

  test('[IHM-53] presents Egoscope in two sentences and lists the six steps in order, none checked', async ({
    page,
  }) => {
    await page.goto('/');

    await expect(page.getByRole('heading', { level: 2, name: 'Getting started' })).toBeVisible();
    await expect(page.getByText(PRESENTATION)).toBeVisible();
    // The guide is the one list that holds its steps; the navigation bar has an entry "To do" too.
    const steps = page.getByRole('list').filter({ hasText: INSTALL }).getByRole('listitem');
    await expect(steps).toHaveCount(6);
    await expect(steps.filter({ hasText: 'To do' })).toHaveCount(6);
    for (const [index, label] of [
      INSTALL,
      VALIDATE,
      ADD_PLAYER,
      REQUEST,
      SAVE_RESULT,
      PROFILE,
    ].entries()) {
      await expect(steps.nth(index)).toContainText(label);
    }
    await expect(steps.filter({ hasText: 'Done' })).toHaveCount(0);
  });

  test('[IHM-53] leads the first three steps to Help, Types and the form that adds a player', async ({
    page,
  }) => {
    await page.goto('/');

    await expect(page.getByRole('link', { name: INSTALL })).toHaveAttribute('href', '/help');
    await expect(page.getByRole('link', { name: VALIDATE })).toHaveAttribute('href', '/types');
    await expect(page.getByRole('link', { name: ADD_PLAYER })).toHaveAttribute(
      'href',
      '/players/new',
    );
  });

  test('[CA-IHM-13] [IHM-55] makes "Request a backtest and copy the prompt" inactive and says "no validated type"', async ({
    page,
  }) => {
    await page.goto('/');

    const request = page.getByRole('button', { name: REQUEST });
    await expect(request).toBeDisabled();
    await expect(request).toHaveAccessibleDescription('no validated type');
    await expect(page.getByRole('link', { name: REQUEST })).toHaveCount(0);
  });

  test('[IHM-53] makes the last two steps inactive, each naming the step to do first', async ({
    page,
  }) => {
    await page.goto('/');

    const save = page.getByRole('button', { name: SAVE_RESULT });
    await expect(save).toBeDisabled();
    await expect(save).toHaveAccessibleDescription(
      'no request yet: request a backtest and copy the prompt first',
    );
    const profile = page.getByRole('button', { name: PROFILE });
    await expect(profile).toBeDisabled();
    await expect(profile).toHaveAccessibleDescription(
      'no profile yet: paste and save the result first',
    );
  });
});
