import { expect, test } from '../fixtures/test';

// The per-caller scenario of this journey: two requests to do born of a detection, one with
// an event whose game was played and one whose game is upcoming, the other with the played
// event alone.
const OWN_DETECTION_REQUEST = 'own-detection-request';
const AFTER_THE_GAME = 'the backtest will come after the game';

test.describe('Detected events of a backtest request', () => {
  test('[CA-BKT-11] [BKT-18] shows each attached event with its measured game, played or upcoming, marks the request urgent while a game is upcoming only, and opens the event', async ({
    page,
    instance,
  }) => {
    const { eventType, urgent, settled } = await instance.seed(OWN_DETECTION_REQUEST);
    const linkTo = (description: string) => ({ name: `${eventType.name}: ${description}` });
    const block = page.getByRole('region', { name: 'Detected events' });
    const urgentMark = block.getByText('Urgent', { exact: true });
    const lines = block.getByRole('listitem');

    await page.goto(`/backtests/${String(urgent.request.id)}`);
    await expect(urgentMark).toBeVisible();
    await expect(lines).toHaveCount(2);
    const played = lines.nth(0);
    await expect(played.getByRole('link', linkTo(urgent.playedEvent.description))).toBeVisible();
    await expect(played.getByText('Played', { exact: true })).toBeVisible();
    await expect(played.getByText(AFTER_THE_GAME)).toBeVisible();
    // The first label of the term opens its definition, which innerText leaves out.
    await expect(played.getByRole('term')).toHaveText(['Measured game'], { useInnerText: true });
    const upcoming = lines.nth(1);
    await expect(
      upcoming.getByRole('link', linkTo(urgent.upcomingEvent.description)),
    ).toBeVisible();
    await expect(upcoming.getByText('Upcoming', { exact: true })).toBeVisible();
    await expect(upcoming.getByRole('term')).toHaveText(['Measured game', 'Time remaining'], {
      useInnerText: true,
    });
    await expect(upcoming.getByText(AFTER_THE_GAME)).toHaveCount(0);

    await page.goto(`/backtests/${String(settled.request.id)}`);
    await expect(lines).toHaveCount(1);
    await expect(lines.getByText('Played', { exact: true })).toBeVisible();
    await expect(lines.getByText(AFTER_THE_GAME)).toBeVisible();
    await expect(urgentMark).toHaveCount(0);

    await lines.getByRole('link', linkTo(settled.playedEvent.description)).click();
    await expect(page).toHaveURL(new RegExp(`/events/${String(settled.playedEvent.id)}$`, 'u'));
  });
});
