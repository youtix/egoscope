// The start of the Lot 2 installation: its server refuses a tick without the secret, and runs a
// due task on a tick with it. It opens the folder, at the earliest instant of its journeys.
// What it leaves: the reference data (the candidate types); the runs of the pass that its ticks
// open, every task due on an installation where nothing ever ran, and what they stored, the
// invented league among it, whose round of 7 November is already final; and the server's clock,
// fixed at 13:30Z on that day. No player, no validated type, no press source and no chat.
import { expect, test } from '../fixtures/test';
import { moveClocks, startClocks, tickUntil } from '../fixtures/ticks';

import type { Locator, Page } from '@playwright/test';

// The afternoon before the last round that the statistics fake holds as final, which a later
// journey needs, at the time of day of the Lot 1 journey.
const STARTS_AT = '2026-11-07T13:00:00Z';
const ENDS_AT = '2026-11-07T13:30:00Z';
// The most that the wait for the purge takes, four ticks of twenty seconds, then the thirty
// seconds of a test of Playwright for the rest.
const SCHEDULED_WORK_MS = 80_000;
const SCREENS_MS = 30_000;
const UNAUTHORIZED = 401;
const PURGE = 'Data purge';

/** Opens App status, and gives the entry of the data purge among its scheduled tasks. */
async function openPurge(page: Page): Promise<Locator> {
  await page.goto('/status');
  const purge = page
    .getByRole('main')
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { level: 3, name: PURGE, exact: true }) });
  await expect(purge).toBeVisible();
  return purge;
}

/** Whether App status, opened again, shows that the last run of the data purge succeeded. */
async function hasPurgeSucceeded(page: Page): Promise<boolean> {
  const purge = await openPurge(page);
  return (await purge.getByText('Succeeded', { exact: true }).count()) === 1;
}

test.describe('the start of the Lot 2 installation', () => {
  test('[TRV-65] [TRV-25] refuses a tick without the secret, which runs nothing and is journaled, runs a due task on a tick with it, and never sets the clock back', async ({
    page,
  }) => {
    test.setTimeout(SCHEDULED_WORK_MS + SCREENS_MS);
    await startClocks(page, STARTS_AT);
    const seeded = await page.request.post('/api/test/seed', { data: { scenarios: [] } });
    expect(seeded.ok()).toBe(true);

    const refused = await page.request.post('/api/tick');
    expect(refused.status()).toBe(UNAUTHORIZED);
    const purge = await openPurge(page);
    await expect(purge.getByText('No run on record', { exact: true })).toBeVisible();

    await tickUntil(page.request, { name: PURGE, isDone: async () => hasPurgeSucceeded(page) });

    await page.goto('/journal?category=trigger_refused');
    await expect(
      page.getByText(/^A call to start the scheduled tasks was refused: .+ No task ran/u),
    ).toBeVisible();

    await moveClocks(page, ENDS_AT);
    // Each refusal names the instant that the clock still reads, so the one before it moved nothing.
    const message =
      "The server's clock reads 2026-11-07T13:30:00.000Z and never goes back: 2026-11-07T13:00:00Z is earlier.";
    await expect(startClocks(page, STARTS_AT)).rejects.toThrow(new Error(message));
    await expect(moveClocks(page, STARTS_AT)).rejects.toThrow(new Error(message));
    await expect(startClocks(page, STARTS_AT)).rejects.toThrow(new Error(message));
  });
});
