import { expect, test } from '../fixtures/test';

// The per-caller scenario of this journey: two requests to do born of a detection, one with
// an event whose game was played and one whose game is upcoming, the other with the played
// event alone. Home lists the requests of the other journeys too, so only these are read.
const OWN_DETECTION_REQUEST = 'own-detection-request';
const AFTER_THE_GAME = 'the backtest will come after the game';

test.describe('Detected events in the to-do list of Home', () => {
  test('[IHM-20] [BKT-18] shows under each request to do born of a detection its attached events, played or upcoming, and opens an event', async ({
    page,
    instance,
  }) => {
    const { eventType, urgent, settled } = await instance.seed(OWN_DETECTION_REQUEST);
    const linkTo = (description: string) => ({ name: `${eventType.name}: ${description}` });
    await page.goto('/');
    // The players have a mapping to establish, so the section "Players" names them too.
    const requests = page.getByRole('region', { name: 'Backtest requests to do' });
    const eventsOf = (player: string) =>
      requests
        .getByRole('listitem')
        .filter({ has: page.getByRole('link', { name: player, exact: true }) })
        .getByRole('list', { name: 'Detected events' })
        .getByRole('listitem');

    const lines = eventsOf(urgent.player.name);
    await expect(lines).toHaveCount(2);
    const played = lines.nth(0);
    await expect(played.getByRole('link', linkTo(urgent.playedEvent.description))).toBeVisible();
    await expect(played.getByText('Played', { exact: true })).toBeVisible();
    await expect(played.getByText(AFTER_THE_GAME)).toBeVisible();
    const upcoming = lines.nth(1);
    const upcomingLink = upcoming.getByRole('link', linkTo(urgent.upcomingEvent.description));
    await expect(upcoming.getByText('Upcoming', { exact: true })).toBeVisible();
    await expect(upcoming.getByRole('term').filter({ hasText: 'Time remaining' })).toBeVisible();
    await expect(upcoming.getByText(AFTER_THE_GAME)).toHaveCount(0);

    const settledLines = eventsOf(settled.player.name);
    await expect(settledLines).toHaveCount(1);
    await expect(
      settledLines.getByRole('link', linkTo(settled.playedEvent.description)),
    ).toBeVisible();
    await expect(settledLines.getByText('Played', { exact: true })).toBeVisible();

    await upcomingLink.click();
    await expect(page).toHaveURL(new RegExp(`/events/${String(urgent.upcomingEvent.id)}$`, 'u'));
  });
});
