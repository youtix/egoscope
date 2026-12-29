// Stand-in, replaced by PT-lot1-journey: no result is pasted, checked nor saved. The import
// screen is read by its title alone, then another player is seeded, whose result is imported and
// calculated already.
import { expect } from '../fixtures/test';

import type { InstanceAnswer } from '../fixtures/instances';
import type { Page } from '@playwright/test';

const SCENARIO = 'own-player-with-cases';

/** The seed of the test's own instance, which its `instance` fixture gives. */
type InstanceSeed = Readonly<{
  seed: (name: typeof SCENARIO) => Promise<InstanceAnswer<typeof SCENARIO>>;
}>;

/** A player whose result is imported, the type of their profile and the number of its valid cases. */
export type ImportedResult = Readonly<{
  player: string;
  eventType: string;
  validCaseCount: number;
}>;

/** Reads the title of the import screen that `page` shows, then seeds the player to read. */
export async function importResult(page: Page, instance: InstanceSeed): Promise<ImportedResult> {
  await expect(page.getByRole('heading', { level: 1, name: 'Import', exact: true })).toBeVisible();

  const { player, eventType, cases } = await instance.seed(SCENARIO);
  return { player: player.name, eventType: eventType.name, validCaseCount: cases.length };
}
