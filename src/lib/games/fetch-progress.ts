// The progress of a long fetch (module map §2.4, games; STA-41): a player's history or the
// installation read of CL-STA-29, as counts of seasons, with the end that the quota the
// owner entered lets the fetch queue reach (CL-STA-15). The screens write its words.
import { count, inArray } from 'drizzle-orm';

import { fetchQueueItems } from '@/lib/db';
import { getParams } from '@/lib/params';
import { nextAvailableAt } from '@/lib/quotas';
import { mapResult, ok } from '@/lib/result';
import { toEpochMs } from '@/lib/time';

import { READ_KINDS } from './fetch-lease';
import { careerProgress, installationRead } from './history';
import { only } from './ingest-teams';

import type { SeasonCounts, SourceNotConfigured } from './history';
import type { Database, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { PlayerId } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/**
 * How far a long fetch is (STA-41): "9 of 14 seasons" as counts, whether it is finished, and
 * the instant by which the queue should have read it, null while it is finished, while no
 * quota is entered or while no unit is pending.
 */
export type FetchProgress = SeasonCounts & Readonly<{ estimatedEndAt: EpochMs | null }>;

const PERCENT = 100;
// The quota of the statistics source is counted per UTC day (CL-TRV-12).
const DAY_MS = 86_400_000;
// The largest season file of the chosen source, a season's box scores in CSV (statistics
// service sheet, "File sizes", test T1): what a unit is taken to download, so that the
// estimate is never earlier than the quota allows.
const FILE_MEGABYTES = 17.9;

/**
 * The files a day that the fetch queue may read outside the reserve kept for levels 1 and 2
 * (STA-39): the smaller of what the entered limits allow, a request per file and the
 * largest file each; null while no limit is entered.
 */
async function filesPerDay(db: Database | Transaction): Promise<number | null> {
  const params = await getParams(db);
  const share = (PERCENT - params.get('games.quotaReserveShare')) / PERCENT;
  const megabytes = params.get('quotas.statsSource.megabytesPerDay');
  const limits = [
    params.get('quotas.statsSource.requestsPerDay'),
    megabytes === null ? null : megabytes / FILE_MEGABYTES,
  ].filter((files) => files !== null);
  return limits.length === 0 ? null : Math.floor(Math.min(...limits) * share);
}

/**
 * The end of the UTC day by which the queue should have read every pending unit, one file
 * each, at the pace of the entered quota from the day on which the source can be called
 * again (STA-41, CL-STA-15); null while no quota is entered, while none makes room, or while
 * no unit is pending.
 */
async function estimatedEnd(db: Database | Transaction): Promise<EpochMs | null> {
  const perDay = await filesPerDay(db);
  const from = await nextAvailableAt(db, 'statsSource');
  const { pending } = only(
    await db
      .select({ pending: count() })
      .from(fetchQueueItems)
      .where(inArray(fetchQueueItems.kind, READ_KINDS)),
  );
  return perDay === null || perDay === 0 || from === null || pending === 0
    ? null
    : toEpochMs(from - (from % DAY_MS) + Math.ceil(pending / perDay) * DAY_MS);
}

/**
 * The progress of the player's history, or of the installation read without a player
 * (STA-41, CL-STA-29): its seasons read of its seasons, whether it is finished, and its
 * estimated end from the quota the owner entered, none while no quota is entered.
 */
export async function fetchProgress(
  db: Database | Transaction,
  playerId?: PlayerId,
): Promise<Result<FetchProgress, SourceNotConfigured>> {
  const counts =
    playerId === undefined
      ? mapResult(await installationRead(db), ({ seasons, read, isFinished }) => ({
          seasonsRead: read.size,
          seasonsTotal: seasons.length,
          isFinished,
        }))
      : await careerProgress(db, playerId);
  if (!counts.ok) {
    return counts;
  }
  const estimatedEndAt = counts.value.isFinished ? null : await estimatedEnd(db);
  return ok({ ...counts.value, estimatedEndAt });
}
