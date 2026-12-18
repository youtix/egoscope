// The world of the sensitive-crosscutting area, Lot 1 (module map, testing): the validated
// bereavement type, and the three states of the whole installation that the status,
// installation-check and parameters journeys read: no successful statistics update for
// three days, the database at 85 % of its capacity with no full export for 31 days, and
// every quota limit entered. The rows that a journey changes are per-caller scenarios of
// src/lib/testing/instances/.
import { and, eq } from 'drizzle-orm';

import { exportDownloads, taskRuns } from '@/lib/db';
import { listRegistry } from '@/lib/params';
import { databaseVolume } from '@/lib/quotas';
import { gameDayStart, toEpochMs, toIsoDate } from '@/lib/time';
import quotaLimits from '@data/fixtures/testing/quota-limits.json';

import { setOwnerParam } from '../factories/params';
import { insertEventType } from '../factories/taxonomy';

import type { EventTypeRow } from '../factories/taxonomy';
import type { World } from '../scenarios';
import type { Database } from '@/lib/db';
import type { ParameterKey } from '@/lib/params';
import type { LimitKey } from '@/lib/quotas';
import type { EpochMs } from '@/lib/time';

/** The identifier of the validated type of the bereavement scenarios, a candidate of the reference data. */
export const BEREAVEMENT = 'bereavement';

// The daily statistics update of a competition day is one run (CL-TRV-23): it starts the
// morning after at the default start, 15:00 Paris, which is 09:00 US Eastern in November,
// probes the source every probe interval, and ends at the cut-off, 20:00 Paris, when the
// source is late; a run that lands its refresh takes two minutes (STA-32).
const MS_PER_MINUTE = 60_000;
const MINUTES_PER_HOUR = 60;
const MS_PER_HOUR = MINUTES_PER_HOUR * MS_PER_MINUTE;
const START_HOUR_EASTERN = 9;
const CUTOFF_HOUR_EASTERN = 14;
const START_OFFSET_MS = START_HOUR_EASTERN * MS_PER_HOUR;
const CUTOFF_OFFSET_MS = CUTOFF_HOUR_EASTERN * MS_PER_HOUR;
const PROBE_INTERVAL_MS = MS_PER_HOUR;
const UPDATE_DURATION_MS = 2 * MS_PER_MINUTE;
const UPDATE_DAY_MS = 86_400_000;
// The probes of a late day: one at the start and one every interval until the cut-off.
const LATE_DAY_PROBES = (CUTOFF_OFFSET_MS - START_OFFSET_MS) / PROBE_INTERVAL_MS;
// The refresh that the source made the morning of the first run, between 11:30 and 13:30 UTC
// as the service sheet measured: the one that the first run ingested and the last that the
// probes of the next two days saw, since the source made none after the games of those days.
const REFRESH_BEFORE_START_MINUTES = 50;
const REFRESH_BEFORE_START_MS = REFRESH_BEFORE_START_MINUTES * MS_PER_MINUTE;

/**
 * When the last successful statistics update of `noStatisticsUpdateForThreeDays` finished:
 * two minutes after its start at 15:00 Paris (09:00 US Eastern) on 16 November 2026. A
 * journey sets the clock three days later, through `/api/test/clock`.
 */
export const STATISTICS_UPDATED_AT: EpochMs = toEpochMs(
  gameDayStart(toIsoDate('2026-11-16')) + START_OFFSET_MS + UPDATE_DURATION_MS,
);

/**
 * When the last full export of `databaseAtEightyFivePercent` was downloaded: the start of
 * 10 November 2026, US Eastern. A journey sets the clock 31 days later, through
 * `/api/test/clock`.
 */
export const LAST_FULL_EXPORT_AT: EpochMs = gameDayStart(toIsoDate('2026-11-10'));

// The sheet of the type, as the nine candidates of data/seeds/event-types.json give it.
const BEREAVEMENT_SHEET = {
  id: BEREAVEMENT,
  name: 'Death of a loved one',
  documentationDifficulty: 'medium',
  isIntimateSubject: true,
  knownInAdvance: false,
  calendarDerivation: null,
  definition: 'The death of a loved one of the followed player is made public.',
  inclusionCriteria:
    "The press reports the death of a member of the player's family or of a person it presents as close to him; the news is dated.",
  exclusionCriteria:
    "The death of a public figure with no personal tie to the player established by the press; the anniversary of a death; a loved one's illness.",
  datingRule:
    'The moment the death becomes public, that is its announcement, not the date of death if earlier.',
  genericExample:
    'A national outlet announces the death of a loved one of player A two days before a game; player A plays that game.',
  cautionNotes:
    'Intimate-subject mark; the description gives no name, family relationship or cause; the player may miss games, and his measured game is then the game of his return.',
} as const;

// The runs of `statistics-update` that the scenario writes, a day apart, each the morning
// after its competition day: the last success, for 15 November, a day without games, so
// that the run does not wait (CL-TRV-23) and ends at its first probe; a run that ended
// `source_late` at the cut-off for 16 November, a day on which the league plays; and a
// failed run for 17 November, the last run. The runs after the success saw no refresh after
// the games of 16 November, so their last refresh is the one that the success ingested.
const UPDATE_RUNS = [
  {
    result: 'succeeded',
    competitionDayOn: '2026-11-15',
    probeCount: 1,
    lengthMs: UPDATE_DURATION_MS,
    passId: '7d2e5b0a-3c41-4f6e-8a19-b0c7d9e1f204',
  },
  {
    result: 'source_late',
    competitionDayOn: '2026-11-16',
    probeCount: LATE_DAY_PROBES,
    lengthMs: CUTOFF_OFFSET_MS - START_OFFSET_MS + UPDATE_DURATION_MS,
    passId: 'e5a31c7f-8d92-4b60-a4c8-39d0b2f17e56',
  },
  {
    result: 'failed',
    competitionDayOn: '2026-11-17',
    probeCount: 1,
    lengthMs: UPDATE_DURATION_MS,
    passId: '2b9f4c1d-6e08-4a35-9d72-c1e4f5a60b13',
  },
] as const;

// The lots of the registry that the scenario reads: every one, Lot 2's limits included.
const EVERY_LOT = 2;

/** Whether `key` is one of the limits that quota-limits.json gives a value, which are those of the registry. */
function isLimitKey(key: ParameterKey): key is LimitKey {
  return Object.hasOwn(quotaLimits, key);
}

// The share of the capacity that the database is brought to, and the bytes of a megabyte,
// the unit of the capacity (TRV-07).
const VOLUME_SHARE = 85;
const PERCENT = 100;
const BYTES_PER_MEGABYTE = 1_000_000;

/**
 * The validated type of the bereavement scenarios (TAX-01, TAX-15): "Death of a loved
 * one", an intimate subject, the candidate of the reference data validated with its own
 * sheet. Once applied, it is left as it is and gives the type, so that scenarios combine.
 */
export async function validatedBereavementType(db: Database): Promise<EventTypeRow> {
  return insertEventType(db, BEREAVEMENT_SHEET);
}

/**
 * Sets a state of the whole installation, loaded only by journeys that run on a server of
 * their own (TRV-26, TRV-32): no successful statistics update for three days. Three runs
 * of `statistics-update`, a day apart, from 15:00 Paris: a success finishing at
 * `STATISTICS_UPDATED_AT`, which the clock set three days later leaves the last one, for
 * 15 November, a day without games; then a run that ended `source_late` at the cut-off,
 * 20:00 Paris, after five hourly probes that saw no refresh after the games of 16 November,
 * a day on which the league plays (CL-TRV-23); then a failed run for 17 November, the last
 * run, so that the last run and the last success are two rows. They are written as the
 * task runs table keeps them. It loads no season: the games that make 16 November a
 * competition day are the league's, which the journey that loads this scenario loads
 * itself (`insertLeagueSeason(db, '2026-27')` sets `games.minBaselineGames` too, a
 * parameter that the parameters journey reads, so no scenario sets it for another).
 * Once applied, it is left as it is.
 */
export async function noStatisticsUpdateForThreeDays(db: Database): Promise<void> {
  const lastSuccessAt = new Date(STATISTICS_UPDATED_AT);
  const held = await db
    .select({ id: taskRuns.id })
    .from(taskRuns)
    .where(and(eq(taskRuns.taskKey, 'statistics-update'), eq(taskRuns.finishedAt, lastSuccessAt)));
  if (held.length > 0) {
    return;
  }
  const firstStartedAt = STATISTICS_UPDATED_AT - UPDATE_DURATION_MS;
  const lastRefreshSeenAt = new Date(firstStartedAt - REFRESH_BEFORE_START_MS);
  await db.insert(taskRuns).values(
    UPDATE_RUNS.map(({ lengthMs, ...run }, index) => {
      const startedAt = new Date(firstStartedAt + index * UPDATE_DAY_MS);
      const finishedAt = new Date(startedAt.getTime() + lengthMs);
      return {
        ...run,
        taskKey: 'statistics-update',
        trigger: 'scheduled',
        dueAt: startedAt,
        startedAt,
        progressAt: finishedAt,
        finishedAt,
        lastRefreshSeenAt,
      } as const;
    }),
  );
}

/**
 * Sets a state of the whole installation, loaded only by journeys that run on a server of
 * their own (TRV-07, TRV-54): the database at 85 % of its entered capacity, with no full
 * export for 31 days once the clock stands that far after `LAST_FULL_EXPORT_AT`. The
 * capacity entered is the database's size as measured now over 0.85, in whole megabytes
 * rounded down, so that the share stays at or above 85 %, whatever limit was entered
 * before unless it gives that share already (a capacity entered tighter than that is
 * therefore left as it is, which no scenario of the world enters); the one full export is written as the
 * downloads table keeps it. Once applied, it is left as it is.
 */
export async function databaseAtEightyFivePercent(db: Database): Promise<void> {
  const { usedBytes, capacityBytes } = await databaseVolume(db);
  if (capacityBytes === null || usedBytes * PERCENT < capacityBytes * VOLUME_SHARE) {
    const capacity = Math.floor((usedBytes * PERCENT) / (VOLUME_SHARE * BYTES_PER_MEGABYTE));
    await setOwnerParam(db, 'quotas.database.capacityMegabytes', capacity);
  }
  const downloadedAt = new Date(LAST_FULL_EXPORT_AT);
  const held = await db
    .select({ id: exportDownloads.id })
    .from(exportDownloads)
    .where(and(eq(exportDownloads.kind, 'full'), eq(exportDownloads.downloadedAt, downloadedAt)));
  if (held.length === 0) {
    await db.insert(exportDownloads).values({ kind: 'full', downloadedAt });
  }
}

/**
 * Sets a state of the whole installation, loaded only by journeys that run on a server of
 * their own (TRV-03, CL-TRV-12): every quota limit, those of Lot 2 too, entered with the
 * value of its service sheet, saved through the registry as the parameters screen saves
 * it. A limit already entered, `databaseAtEightyFivePercent`'s capacity among them, is
 * left as it is.
 */
export async function everyQuotaLimitEntered(db: Database): Promise<void> {
  const registry = await listRegistry(db, EVERY_LOT);
  for (const { key, setting } of registry) {
    if (isLimitKey(key) && setting?.value === null) {
      await setOwnerParam(db, key, quotaLimits[key]);
    }
  }
}

/** The scenarios of the sensitive-crosscutting area, Lot 1, by name: each starts with the area's name. */
export const sensitiveCrosscuttingLot1: World = {
  'sensitive-crosscutting-validated-bereavement-type': validatedBereavementType,
  'sensitive-crosscutting-no-statistics-update-for-three-days': noStatisticsUpdateForThreeDays,
  'sensitive-crosscutting-database-at-85-percent': databaseAtEightyFivePercent,
  'sensitive-crosscutting-every-quota-limit-entered': everyQuotaLimitEntered,
};
