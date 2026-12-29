import { expect, test } from '../fixtures/test';

// Every Lot 1 screen of module map section 3.3 outside the two access screens, with an
// invented player, the slug of a candidate type and integer identifiers.
const PLAYER = '/players/3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b';
const LOT_1_SCREENS = [
  '/',
  '/players',
  '/players/new',
  PLAYER,
  `${PLAYER}/edit`,
  `${PLAYER}/delete`,
  `${PLAYER}/profiles/media-storm`,
  '/profiles',
  '/cases/7',
  '/events/12',
  '/events/12/edit',
  '/events/12/withdraw',
  '/backtests',
  '/backtests/31',
  '/backtests/31/import',
  '/types',
  '/types/media-storm',
  '/types/media-storm/edit',
  '/types/media-storm/validate',
  '/types/media-storm/split',
  '/types/media-storm/review-events',
  '/types/media-storm/trend',
  '/types/merge',
  '/types/explore',
  '/more',
  '/settings',
  '/settings/account',
  '/settings/display',
  '/settings/parameters',
  '/journal',
  '/journal?entry=8',
  '/status',
  '/method',
  '/help',
] as const;

test.describe('without a session', () => {
  test.use({ signedIn: false });

  for (const path of LOT_1_SCREENS) {
    test(`[IHM-16] [IHM-10] sends ${path} to the login page without a session, to come back to it`, async ({
      page,
    }) => {
      await page.goto(path);

      await expect(page).toHaveURL(`/log-in?${new URLSearchParams({ next: path }).toString()}`);
    });
  }
});
