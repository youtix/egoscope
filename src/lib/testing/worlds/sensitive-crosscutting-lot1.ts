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
import { gameDayStart, toIsoDate } from '@/lib/time';
import quotaLimits from '@data/fixtures/testing/quota-limits.json';

import { setOwnerParam } from '../factories/params';
import { insertEventType } from '../factories/taxonomy';
import { present } from '../rows';

import type { EventTypeRow } from '../factories/taxonomy';
import type { World } from '../scenarios';
import type { Database } from '@/lib/db';
import type { ParameterKey } from '@/lib/params';
import type { LimitKey } from '@/lib/quotas';
import type { EpochMs } from '@/lib/time';

/** The identifier of the validated type of the bereavement scenarios, a candidate of the reference data. */
export const BEREAVEMENT = 'bereavement';

/**
 * When the last successful statistics update of `noStatisticsUpdateForThreeDays` finished:
 * the start of 16 November 2026, US Eastern. A journey sets the clock three days later,
 * through `/api/test/clock`.
 */
export const STATISTICS_UPDATED_AT: EpochMs = gameDayStart(toIsoDate('2026-11-16'));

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

// The statistics update that ran on the competition day before, and its probe: one run,
// due and started at once.
const UPDATE_COMPETITION_DAY = '2026-11-15';
const UPDATE_PASS = '7d2e5b0a-3c41-4f6e-8a19-b0c7d9e1f204';
const UPDATE_PROBES = 1;

// The lots of the registry that the scenario reads: every one, Lot 2's limits included.
const EVERY_LOT = 2;

/** Whether `key` is a quota limit, rather than one of the two warning shares of the quotas family. */
function isLimitKey(key: ParameterKey): key is LimitKey {
  return (
    key.startsWith('quotas.') &&
    key !== 'quotas.warningShare' &&
    key !== 'quotas.databaseWarningShare'
  );
}

/** The limit that the service sheet of `key` gives, null when quota-limits.json holds none. */
function sheetValue(key: LimitKey): number | null {
  return Object.entries(quotaLimits).find(([name]) => name === key)?.[1] ?? null;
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
 * their own (TRV-32, TRV-26): no successful statistics update for three days. One run of
 * `statistics-update` succeeded at `STATISTICS_UPDATED_AT`, which the clock set three days
 * later leaves the last one, written as the task runs table keeps it. Once applied, it is
 * left as it is.
 */
export async function noStatisticsUpdateForThreeDays(db: Database): Promise<void> {
  const finishedAt = new Date(STATISTICS_UPDATED_AT);
  const held = await db
    .select({ id: taskRuns.id })
    .from(taskRuns)
    .where(and(eq(taskRuns.taskKey, 'statistics-update'), eq(taskRuns.finishedAt, finishedAt)));
  if (held.length > 0) {
    return;
  }
  await db.insert(taskRuns).values({
    taskKey: 'statistics-update',
    trigger: 'scheduled',
    dueAt: finishedAt,
    startedAt: finishedAt,
    progressAt: finishedAt,
    finishedAt,
    result: 'succeeded',
    passId: UPDATE_PASS,
    competitionDayOn: UPDATE_COMPETITION_DAY,
    probeCount: UPDATE_PROBES,
    lastRefreshSeenAt: finishedAt,
  });
}

/**
 * Sets a state of the whole installation, loaded only by journeys that run on a server of
 * their own (TRV-07, TRV-54): the database at 85 % of its entered capacity, with no full
 * export for 31 days once the clock stands that far after `LAST_FULL_EXPORT_AT`. The
 * capacity entered is the database's size as measured now over 0.85, in whole megabytes
 * rounded down, so that the share stays at or above 85 %, whatever limit was entered
 * before unless it gives that share already; the one full export is written as the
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
      await setOwnerParam(db, key, present(sheetValue(key), `the sheet value of ${key}`));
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
