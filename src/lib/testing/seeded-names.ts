import { count, gt } from 'drizzle-orm';

import { followedPlayers } from '@/lib/db';

import type { Database } from '@/lib/db';

/**
 * The display names that two or more followed players of `db` bear, each once, in
 * alphabetical order. The guard of the seeds reads what the screens show of each followed
 * player by his name, so it would keep one player alone of such a name: no seed of the
 * registries may leave one (TRV-76).
 */
export async function sharedNames(db: Database): Promise<readonly string[]> {
  const rows = await db
    .select({ name: followedPlayers.displayName })
    .from(followedPlayers)
    .groupBy(followedPlayers.displayName)
    .having(gt(count(), 1));
  return rows.map(({ name }) => name).toSorted((left, right) => left.localeCompare(right, 'en'));
}
