import { serverUrl } from '../fixtures/hermetic-server';
import { expect, test } from '../fixtures/test';

// The per-caller scenario of this journey: an article of its own with its two players, its
// three results in order and its event, which the journey only reads.
const OWN_ARTICLE_FATE = 'own-article-fate';
const NO_LONGER_EXISTS = 'This item no longer exists';
const NOT_FOUND = 404;
// What the session control answers once the cookie of the session is set.
const SESSION_OPENED = 204;
// The largest identifier of an `articles` row, which no article of this server has.
const NO_ARTICLE_ID = '2147483647';
// The instants of the instance, in Paris time (the instance writes them in UTC on 9 November
// 2026).
const RETAINED = 'Mon 9 Nov 2026, 10:00 (Approximate)';
const FIRST_COLLECTED = 'Mon 9 Nov 2026, 12:30';
const CORRECTED = 'You corrected the player on Mon 9 Nov 2026, 15:15.';

test.describe('the fate of an article', () => {
  test('[DET-54] [DET-53] [DET-47] [IHM-15] shows the references of an article, its recognized players, every result in order with its origin, model and instructions version, the player correction, and the event it is attached to', async ({
    page,
    instance,
  }) => {
    const { article, players, event, models } = await instance.seed(OWN_ARTICLE_FATE);

    await page.goto(`/collection/articles/${String(article.id)}`);

    await expect(page.getByRole('heading', { level: 1, name: 'Article' })).toBeVisible();
    await expect(page.getByText('Times in Paris time')).toBeVisible();
    // The label of the term opens its one-sentence definition (IHM-15).
    await page.getByRole('button', { name: 'Article', exact: true }).click();
    await expect(page.getByText('A press item collected from a news feed.')).toBeVisible();
    await page.keyboard.press('Escape');

    await expect(page.getByText(article.title, { exact: true })).toBeVisible();
    await expect(page.getByText(article.outlet, { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: article.link })).toHaveAttribute(
      'href',
      article.link,
    );
    await expect(page.getByText(RETAINED, { exact: true })).toBeVisible();
    await expect(page.getByText(FIRST_COLLECTED, { exact: true })).toBeVisible();
    await expect(page.getByText('Attached', { exact: true }).first()).toBeVisible();

    await expect(page.getByRole('link', { name: players.recognized.name })).toBeVisible();
    await expect(page.getByRole('link', { name: players.added.name })).toBeVisible();
    await expect(page.getByText('Found by the prefilter', { exact: true })).toBeVisible();
    await expect(page.getByText('Added by you', { exact: true })).toBeVisible();

    await expect(page.getByRole('heading', { level: 3 })).toHaveText([
      `Result 1: ${players.recognized.name}`,
      `Result 2: ${players.recognized.name}`,
      `Result 3: ${players.added.name}`,
    ]);
    await expect(page.getByText(models.first, { exact: true })).toBeVisible();
    await expect(page.getByText(models.second, { exact: true })).toBeVisible();
    // Two model results have a model and an instructions version, the owner's has neither.
    await expect(page.getByText('Provider and model', { exact: true })).toHaveCount(2);
    await expect(page.getByText('Instructions version', { exact: true })).toHaveCount(2);
    await expect(page.getByText('Model', { exact: true })).toHaveCount(2);
    await expect(page.getByText('You', { exact: true })).toHaveCount(1);
    await expect(page.getByText('Player correction', { exact: true })).toHaveCount(1);
    await expect(page.getByText(CORRECTED, { exact: true })).toBeVisible();

    await expect(page.getByText('Below threshold', { exact: true })).toBeVisible();
    await expect(page.getByText('Superseded', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Detection confidence' })).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Event type' })).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Attached events' })).toHaveCount(1);

    const eventLinks = page.getByRole('link', { name: `Open event ${String(event.id)}` });
    await expect(eventLinks).toHaveCount(2);
    await expect(eventLinks.first()).toHaveAttribute('href', `/events/${String(event.id)}`);
    await eventLinks.first().click();
    await expect(page).toHaveURL(new RegExp(`/events/${String(event.id)}$`, 'u'));
  });

  test('[CL-DSN-05] [CL-IHM-19] shows the page of a missing item for an article that does not exist and for an address that names none', async ({
    page,
  }) => {
    for (const segment of [NO_ARTICLE_ID, 'abc']) {
      await page.goto(`/collection/articles/${segment}`);

      await expect(page.getByRole('heading', { level: 1 })).toHaveText(NO_LONGER_EXISTS);
    }
  });

  test('[IHM-16] is not found on the Lot 1 server, which serves no Lot 2 screen', async ({
    request,
  }) => {
    const session = await request.post(`${serverUrl(1)}/api/test/session`);
    const response = await request.get(`${serverUrl(1)}/collection/articles/1`, {
      maxRedirects: 0,
    });

    expect(session.status()).toBe(SESSION_OPENED);
    expect(response.status()).toBe(NOT_FOUND);
  });
});
