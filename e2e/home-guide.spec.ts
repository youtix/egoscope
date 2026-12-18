import { expect, test } from './fixtures/test';

const INSTALL = 'Install the app on your phone (optional)';
const VALIDATE = 'Validate at least one event type';
const ADD_PLAYER = 'Add at least one player';
const REQUEST = 'Request a backtest and copy the prompt';
const SAVE_RESULT = 'Paste and save the result';
const PROFILE = 'Look at the first profile';

// A followed player's identifier is a uuid, and a profile's address ends with its type's slug.
const PLAYER_PAGE = /^\/players\/[0-9a-f-]{36}$/u;
const REQUEST_PAGE = /^\/backtests\/\d+$/u;
const REQUEST_PAGE_URL = /\/backtests\/\d+$/u;
const PROFILE_PAGE = /^\/players\/[0-9a-f-]{36}\/profiles\/[a-z0-9-]+$/u;
const PROFILE_PAGE_URL = /\/players\/[0-9a-f-]{36}\/profiles\/[a-z0-9-]+$/u;

// The player with cases of every status has a validated type, an imported request and profiles, so every
// step of the guide leads to its screen. Other journeys follow other players and requests
// on the shared server, so this one never asserts which player, request or profile a step
// opens first, only the screen it leads to. It never hides the guide, which nothing could
// reopen before Help is built, so it needs no instance of its own.
test.describe('the getting-started guide of Home', () => {
  test.beforeEach(async ({ request }) => {
    const answer = await request.post('/api/test/seed', {
      data: { scenarios: ['player-with-cases-of-every-status'] },
    });
    expect(answer.status(), 'The seed control refused the scenario').toBe(200);
  });

  test('[IHM-53] checks the steps that stored data prove, and leaves the others to the owner', async ({
    page,
  }) => {
    await page.goto('/');

    const steps = page.getByRole('listitem');
    await expect(steps.filter({ hasText: VALIDATE }).getByText('Done')).toBeVisible();
    await expect(steps.filter({ hasText: ADD_PLAYER }).getByText('Done')).toBeVisible();
    await expect(steps.filter({ hasText: REQUEST }).getByText('Done')).toBeVisible();
    await expect(steps.filter({ hasText: SAVE_RESULT }).getByText('Done')).toBeVisible();
    await expect(steps.filter({ hasText: INSTALL }).getByText('To do')).toBeVisible();
  });

  // Reopened at its address, the app shows the last screen that the owner left (IHM-41): each
  // of these journeys therefore opens Home once and follows one link from it.
  test('[IHM-53] leads the installation step to Help', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('link', { name: INSTALL }).click();
    await expect(page).toHaveURL(/\/help$/u);
  });

  test('[IHM-53] leads the step on event types to the Types screen', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('link', { name: VALIDATE }).click();
    await expect(page).toHaveURL(/\/types$/u);
    await expect(page.getByRole('heading', { level: 1, name: 'Types' })).toBeVisible();
  });

  test('[IHM-53] leads the step on players to the form that adds a player', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('link', { name: ADD_PLAYER }).click();
    await expect(page).toHaveURL(/\/players\/new$/u);
  });

  test('[IHM-53] leads the steps that name a player, a request or a profile to their screens', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.getByRole('link', { name: REQUEST })).toHaveAttribute('href', PLAYER_PAGE);
    await expect(page.getByRole('link', { name: PROFILE })).toHaveAttribute('href', PROFILE_PAGE);
    await expect(page.getByRole('link', { name: SAVE_RESULT })).toHaveAttribute(
      'href',
      REQUEST_PAGE,
    );

    await page.getByRole('link', { name: SAVE_RESULT }).click();
    await expect(page).toHaveURL(REQUEST_PAGE_URL);
  });

  test('[IHM-53] leads the step on the first profile to the profile of a player', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByRole('link', { name: PROFILE }).click();
    await expect(page).toHaveURL(PROFILE_PAGE_URL);
  });
});
