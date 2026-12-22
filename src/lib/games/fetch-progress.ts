// The progress of a long fetch (module map §2.4, games; STA-41): a player's history or the
// installation read of CL-STA-29, as counts of seasons, with the end that the quota the
// owner entered lets the fetch queue reach (CL-STA-15). The screens write its words.
import { count, inArray } from 'drizzle-orm';

import { fetchQueueItems } from '@/lib/db';
import { getParams } from '@/lib/params';
import { nextAvailableAt, periodUse } from '@/lib/quotas';
import { mapResult, ok } from '@/lib/result';
import { now, toEpochMs } from '@/lib/time';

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

// What a file costs against each limit of the source: a request, and the megabytes of the
// largest file.
const FILE_COSTS = [
  ['quotas.statsSource.requestsPerDay', 1],
  ['quotas.statsSource.megabytesPerDay', FILE_MEGABYTES],
] as const;

/** The files that the fetch queue may read on a whole day, and on what is left of today (a part of a file included). */
type Room = Readonly<{ perDay: number; today: number }>;

/**
 * The files that the fetch queue may read outside the reserve kept for levels 1 and 2
 * (STA-39), a request per file and the largest file each, the tighter entered limit ruling:
 * on a whole day, and on what is left of today once today's use is counted (CL-TRV-12);
 * null while no limit is entered.
 */
async function room(db: Database | Transaction): Promise<Room | null> {
  const params = await getParams(db);
  const share = (PERCENT - params.get('games.quotaReserveShare')) / PERCENT;
  const use = await periodUse(db, 'statsSource');
  const files = FILE_COSTS.flatMap(([key, cost]) => {
    const value = params.get(key);
    const used = use.find((line) => line.key === key)?.used ?? 0;
    return value === null
      ? []
      : { perDay: (value * share) / cost, today: (value * share - used) / cost };
  });
  return files.length === 0
    ? null
    : {
        perDay: Math.floor(Math.min(...files.map((limit) => limit.perDay))),
        today: Math.min(...files.map((limit) => limit.today)),
      };
}

/**
 * The end of the UTC day by which the queue should have read every pending unit, one file
 * each, at the pace of the entered quota from the day on which the source can be called
 * again, that day giving only what is left of it when it is today (STA-41, CL-STA-15); null
 * while no quota is entered, while none makes room, or while no unit is pending.
 */
async function estimatedEnd(db: Database | Transaction): Promise<EpochMs | null> {
  const files = await room(db);
  const from = await nextAvailableAt(db, 'statsSource');
  const { pending } = only(
    await db
      .select({ pending: count() })
      .from(fetchQueueItems)
      .where(inArray(fetchQueueItems.kind, READ_KINDS)),
  );
  if (from === null || pending === 0 || files === null || files.perDay === 0) {
    return null;
  }
  const day = from - (from % DAY_MS);
  const at = now();
  // A day that is not today starts whole; today, which the source can be called on, gives
  // what is left of it, less than a file more than a whole day, so that `later` is never
  // below zero.
  const firstDay = day === at - (at % DAY_MS) ? files.today : files.perDay;
  const later = Math.ceil((pending - firstDay) / files.perDay);
  return toEpochMs(day + (1 + later) * DAY_MS);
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
          // Once finished, the current season that the source may not publish yet is excused
          // (CL-STA-30), so that a finished read counts every season it holds as read.
          seasonsTotal: isFinished ? read.size : seasons.length,
          isFinished,
        }))
      : await careerProgress(db, playerId);
  if (!counts.ok) {
    return counts;
  }
  const estimatedEndAt = counts.value.isFinished ? null : await estimatedEnd(db);
  return ok({ ...counts.value, estimatedEndAt });
}
