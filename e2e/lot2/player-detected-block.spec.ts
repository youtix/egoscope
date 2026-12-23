import { expect, test } from '../fixtures/test';

// The per-caller scenario of this journey: a paused player with exposure counts and three
// detected events, written now.
const OWN_PLAYER_DETECTED_BLOCK = 'own-player-detected-block';

// On this shared server, the journey reads only the player that its own instance seeded.
test.describe('The detected events block of the player page', () => {
  test('[JOU-03] [JOU-26] [DET-57] [DET-43] [DET-25] [DET-32] [CL-JOU-19] shows the exposure indicator and his three detected events, and follows the link of one to its page', async ({
    page,
    instance,
  }) => {
    const { player, eventType, exposure, modelEvent, dismissedEvent, ownEvent } =
      await instance.seed(OWN_PLAYER_DETECTED_BLOCK);
    await page.goto(`/players/${player.id}`);
    const block = page.getByRole('region', { name: 'Detected events' });

    await expect(block.getByRole('heading', { level: 2, name: 'Detected events' })).toBeVisible();
    await expect(block.getByText('Exposure', { exact: true })).toBeVisible();
    await expect(
      block.getByText(
        `${String(exposure.articleCount)} articles citing this player, over the last ${String(exposure.windowDays)} days`,
      ),
    ).toBeVisible();
    const lines = block.getByRole('listitem');
    await expect(lines).toHaveCount(3);
    await expect(lines.nth(0).getByRole('definition')).toHaveText([
      eventType.name,
      String(modelEvent.confidence),
      'Dating to verify',
    ]);
    await expect(lines.nth(1).getByRole('definition')).toHaveText([
      `${eventType.name}Dismissed`,
      String(dismissedEvent.confidence),
      'Old fact, before tip-off',
    ]);
    await expect(lines.nth(2).getByRole('definition')).toHaveText([eventType.name, 'You']);
    await expect(
      block.getByRole('link', { name: 'Show every detected event of this player' }),
    ).toHaveCount(0);

    const link = lines.nth(2).getByRole('link', { name: eventType.name });
    await expect(link).toHaveAttribute('href', `/events/${String(ownEvent.id)}`);
    await link.click();

    await expect(page).toHaveURL(new RegExp(`/events/${String(ownEvent.id)}$`, 'u'));
  });
});
