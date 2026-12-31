// The work that follows the import: the scheduler measures the cases and calculates the profile,
// on the page of the player. The save asks for that work itself, so the first look may find it
// done; the component tests of the summary and of the player's page prove its states in progress.
import { expect } from '../fixtures/test';
import { tickUntil } from '../fixtures/ticks';

import type { Page } from '@playwright/test';

const UNAUTHORIZED = 401;

/** What the calculation gives: a profile of the type, with that number of valid cases. */
type Awaited = Readonly<{ eventType: string; validCaseCount: number }>;

/** Loads the page of the player again, and says whether the profile of the type is calculated. */
async function isCalculated(page: Page, { eventType, validCaseCount }: Awaited): Promise<boolean> {
  await page.reload();
  const main = page.getByRole('main');
  const line = main.getByRole('listitem', { name: eventType, exact: true });
  await expect(line).toBeVisible();
  const count = String(validCaseCount);
  const counted = await line
    .getByText(`${count} valid cases: ${count} historical`, { exact: true })
    .count();
  const awaited = await main
    .getByText('Recalculation in progress')
    .or(main.getByText('Awaiting statistics'))
    .count();
  return counted === 1 && awaited === 0;
}

/**
 * Posts a tick without the secret, which the app refuses (TRV-65), then lets the scheduler work
 * until the page of the player, which `page` shows, gives the calculated profile.
 */
export async function runScheduledWork(page: Page, awaited: Awaited): Promise<void> {
  const refused = await page.request.post('/api/tick');
  expect(refused.status()).toBe(UNAUTHORIZED);

  await tickUntil(page.request, {
    name: `The calculation of the profile of ${awaited.eventType}`,
    isDone: async () => isCalculated(page, awaited),
  });
}
