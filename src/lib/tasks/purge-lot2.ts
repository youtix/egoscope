// The purge's steps of Lot 2 (module map §1.10 "Purge steps", §4 `purge`): the press purge of
// the collection, with its journal entry, then detection's exposure counts and runs. `purge.ts`
// lists them after the steps of Lot 1 and before the day's size sample.
import { purgeExpired as purgeCollectionData } from '@/lib/collection';
import { purgeExpiredExposure, purgeExpiredRuns } from '@/lib/detection';
import { record } from '@/lib/journal';
import { isLotActive } from '@/lib/navigation';

import type { Transaction } from '@/lib/db';
import type { Lot } from '@/lib/env';
import type { EpochMs } from '@/lib/time';

/** What the purge's steps are given: its instant, its terms and the run of the purge. */
type Lot2Retention = Readonly<{
  now: EpochMs;
  retentionDays: number;
  timeZone: string;
  taskRunId: number;
}>;

/** One step of the purge of Lot 2, in its transaction: the number of rows it removed. */
type Lot2PurgeStep = (tx: Transaction, retention: Lot2Retention) => Promise<number>;

const LOT_2: Lot = 2;

/**
 * The press purge (COL-39, CL-COL-12, CL-COL-08): removes what the collection keeps past its
 * terms and journals the pass with its three figures, zeros included, in the run of the purge.
 * Gives the number of everything that it removed, source reads and daily counts included.
 */
export async function purgeCollection(tx: Transaction, retention: Lot2Retention): Promise<number> {
  const { articleCount, excerptCount, traceCount, sourceReadCount, dailyCountCount } =
    await purgeCollectionData(tx, { now: retention.now });
  await record(tx, {
    messageKey: 'press_articles_purged',
    taskRunId: retention.taskRunId,
    params: { articleCount, excerptCount, traceCount },
  });
  return articleCount + excerptCount + traceCount + sourceReadCount + dailyCountCount;
}

/**
 * Detection's exposure counts, counted from the owner's day of the purge's instant
 * (CL-JOU-19, CL-TRV-16). Gives the number of daily counts deleted.
 */
export async function purgeExposureCounts(
  tx: Transaction,
  retention: Lot2Retention,
): Promise<number> {
  return purgeExpiredExposure(tx, retention.now);
}

/**
 * The detection journal of the runs started before the retention (DET-55, TRV-48). Gives the
 * number of entries deleted.
 */
export async function purgeDetectionRuns(
  tx: Transaction,
  retention: Lot2Retention,
): Promise<number> {
  return purgeExpiredRuns(tx, retention);
}

// The steps of Lot 2, in the order of module map 1.10.
const LOT_2_PURGE_STEPS: readonly Lot2PurgeStep[] = [
  purgeCollection,
  purgeExposureCounts,
  purgeDetectionRuns,
  // The slot of notifications: purgeExpired of @/lib/notifications (final messages past journal.retentionDays, used or expired link codes, daily counts before the owner's previous day; notifications data model 1.8), one import and one entry with its test, by the task that builds it.
];

/**
 * The steps of Lot 2 (module map §1.10 and §4 `purge`): `lot2` while the build serves Lot 2,
 * none otherwise, so that a Lot 1 build calls nothing of Lot 2. The parameter lets a test prove
 * the gate with a list of its own.
 */
export function lot2PurgeSteps(
  lot2: readonly Lot2PurgeStep[] = LOT_2_PURGE_STEPS,
): readonly Lot2PurgeStep[] {
  return isLotActive(LOT_2) ? lot2 : [];
}
