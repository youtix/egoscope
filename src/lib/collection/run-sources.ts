// The sources that a collection run reads (COL-09, COL-10, COL-13, COL-15): those active at
// its start.
import 'server-only';

import { and, asc, eq, gt, lte, notExists } from 'drizzle-orm';

import { pressSourceDeactivations, pressSources } from '@/lib/db';

import type { RunSource } from './read-record';
import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

/**
 * The sources that the run started at `firstStartedAt` reads, in the order they were added:
 * those active now that were already active at its start, added (attested) by then and
 * reactivated since by no change; deactivated and withdrawn ones are not read (COL-09,
 * COL-10). A source that the owner adds or reactivates during a run waits for the next
 * one: the set that the run reads can then only shrink, so that no source appears unread
 * after the read that applied the run's health, which would apply it twice (COL-15, COL-41).
 */
export async function runSources(
  db: Database,
  firstStartedAt: EpochMs,
): Promise<readonly RunSource[]> {
  const start = new Date(firstStartedAt);
  const reactivatedSince = db
    .select({ id: pressSourceDeactivations.id })
    .from(pressSourceDeactivations)
    .where(
      and(
        eq(pressSourceDeactivations.pressSourceId, pressSources.id),
        gt(pressSourceDeactivations.reactivatedAt, start),
      ),
    );
  return db
    .select({
      id: pressSources.id,
      outletName: pressSources.outletName,
      feedUrl: pressSources.feedUrl,
      language: pressSources.language,
      outletTimeZone: pressSources.outletTimeZone,
    })
    .from(pressSources)
    .where(
      and(
        eq(pressSources.activationStatus, 'active'),
        lte(pressSources.publicSportsPressAttestedAt, start),
        notExists(reactivatedSince),
      ),
    )
    .orderBy(asc(pressSources.id));
}
