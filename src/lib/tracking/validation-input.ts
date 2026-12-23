// What the validation table is computed from (SUI-23 to SUI-25, CL-SUI-20), read from the stored
// data and mapped to the engine's input: every tracked case as the read model reads it, with its
// stored gap, the dismissal of all its events and its co-occurrence; the regrouping exits as
// stored; the valid historical cases; and the followed players and the event types, in the order
// of their lists. It decides no place, row or order of the engine's and writes nothing.

import { and, asc, eq, exists, inArray, max, or, sql } from 'drizzle-orm';

import {
  cases,
  events,
  eventTypes,
  followedPlayers,
  games,
  regroupingExits,
  trackedCases,
} from '@/lib/db';
import { coOccurringTypeIds } from '@/lib/sensitivity';

import { readTrackedCases } from './queries';
import { instantOf, required } from './stored-values';

import type { TrackedCase } from './queries';
import type { FrozenForecast } from './stored-forecast';
import type { Database, Transaction } from '@/lib/db';
import type {
  CaseId,
  GapStatus,
  TableForecast,
  TableHistoricalCase,
  TableTrackedCase,
  TrackedCaseOutcome,
  ValidationTableInput,
} from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

type Reader = Database | Transaction;

/** A tracked case's stored gap and, when every one of its events is dismissed, the latest dismissal. */
type StoredMeasure = Readonly<{
  normalizedGap: number | null;
  gapStatus: GapStatus | null;
  allEventsDismissedAt: EpochMs | null;
}>;

/**
 * The stored gap of each tracked case and the instant of the dismissal that left none of its
 * events undismissed, null while one is not dismissed (SEN-10, CL-DET-09), in one statement.
 */
async function storedMeasures(db: Reader): Promise<ReadonlyMap<CaseId, StoredMeasure>> {
  const rows = await db
    .select({
      caseId: cases.id,
      normalizedGap: cases.normalizedGap,
      gapStatus: cases.gapStatus,
      allDismissed: sql<boolean>`bool_and(${events.detectedStatus} IS NOT DISTINCT FROM 'dismissed')`,
      lastDismissedAt: max(events.dismissedAt),
    })
    .from(trackedCases)
    .innerJoin(cases, eq(cases.id, trackedCases.caseId))
    .leftJoin(events, eq(events.caseId, cases.id))
    .groupBy(cases.id);
  return new Map(
    rows.map((row) => [
      row.caseId,
      {
        normalizedGap: row.normalizedGap,
        gapStatus: row.gapStatus,
        allEventsDismissedAt: row.allDismissed ? instantOf(required(row.lastDismissedAt)) : null,
      },
    ]),
  );
}

/** Where a tracked case's measurement stands: its status, its measured game's start, its stored gap. */
function outcomeOf(tracked: TrackedCase, measure: StoredMeasure): TrackedCaseOutcome {
  const { status } = tracked;
  const measuredGameStartAt = tracked.measuredGame?.scheduledStartAt ?? null;
  if (status === 'measured' || status === 'excluded') {
    return {
      status,
      measuredGameStartAt: required(measuredGameStartAt),
      normalizedGap: required(measure.normalizedGap),
      gapStatus: required(measure.gapStatus),
    };
  }
  return { status, measuredGameStartAt };
}

/** The stored frozen or late forecast, none for a freeze without forecast or before the freeze (ALE-29). */
function tableForecast(forecast: FrozenForecast | null): TableForecast | null {
  return forecast === null || forecast.state === 'none'
    ? null
    : { state: forecast.state, forecast: forecast.forecast };
}

/** A tracked case as the table reads it, from the read model and the stored measure. */
function tableCase(
  tracked: TrackedCase,
  measure: StoredMeasure,
  coOccurring: ReadonlyMap<CaseId, readonly string[]>,
): TableTrackedCase {
  return {
    caseId: tracked.caseId,
    playerId: tracked.playerId,
    eventTypeId: tracked.eventTypeId,
    createdAt: tracked.createdAt,
    expectedGameStartAt: tracked.expectedGame?.scheduledStartAt ?? null,
    outcome: outcomeOf(tracked, measure),
    frozenForecast: tableForecast(tracked.forecast),
    isCoOccurring: (coOccurring.get(tracked.caseId) ?? []).length > 0,
    decisions: tracked.decisions.map(({ effect, decidedAt, replacedGameStartAt }) => ({
      effect,
      decidedAt,
      replacedGameStartAt,
    })),
    allEventsDismissedAt: measure.allEventsDismissedAt,
  };
}

/** The valid historical cases, every player and type: measured, with their game's start and gap (SUI-24). */
async function historicalCases(db: Reader): Promise<readonly TableHistoricalCase[]> {
  const rows = await db
    .select({
      caseId: cases.id,
      playerId: cases.playerId,
      eventTypeId: cases.eventTypeId,
      startAt: games.scheduledStartAt,
      normalizedGap: cases.normalizedGap,
    })
    .from(cases)
    .innerJoin(games, eq(games.id, cases.measuredGameId))
    .where(and(eq(cases.origin, 'historical'), eq(cases.status, 'measured')));
  return rows.map(({ startAt, normalizedGap, ...row }) => ({
    ...row,
    measuredGameScheduledStartAt: instantOf(startAt),
    normalizedGap: required(normalizedGap),
  }));
}

/**
 * The event types that may have a row, by creation then identifier, with their statuses
 * (SUI-23, CL-SUI-11, CL-SUI-20): the validated and the withdrawn ones, and any other that has a
 * tracked case or a regrouping exit, whose pairs may have rows.
 */
async function rosterTypes(db: Reader): Promise<ValidationTableInput['eventTypes']> {
  const trackedOfType = db
    .select({ caseId: cases.id })
    .from(trackedCases)
    .innerJoin(cases, eq(cases.id, trackedCases.caseId))
    .where(eq(cases.eventTypeId, eventTypes.id));
  const exitOfType = db
    .select({ id: regroupingExits.id })
    .from(regroupingExits)
    .where(eq(regroupingExits.eventTypeId, eventTypes.id));
  return db
    .select({ eventTypeId: eventTypes.id, status: eventTypes.status })
    .from(eventTypes)
    .where(
      or(
        inArray(eventTypes.status, ['validated', 'withdrawn']),
        exists(trackedOfType),
        exists(exitOfType),
      ),
    )
    .orderBy(asc(eventTypes.createdAt), asc(eventTypes.id));
}

/**
 * Reads what the validation table is computed from (SUI-23 to SUI-25, SUI-28, ALE-29, CL-SUI-06,
 * CL-SUI-11, CL-SUI-16, CL-SUI-20, CL-DET-09): every tracked case, read by `readTrackedCases`, its
 * stored freeze passed only in the states `frozen` and `late`, its decisions in their recording
 * order, its stored gap, the latest dismissal when all of its events are dismissed, and whether
 * `coOccurringTypeIds` gives it a type; the regrouping exits as stored; the measured historical
 * cases; every followed player, by normalized display name then identifier, and the event types
 * of `rosterTypes`, each with its stored status. The number of statements grows with
 * the players that have a detected or calendar case, never with the cases.
 */
export async function validationInput(db: Reader): Promise<ValidationTableInput> {
  const tracked = await readTrackedCases(db, sql`true`);
  const [measures, coOccurring, exits, historical, players, types] = await Promise.all([
    storedMeasures(db),
    coOccurringTypeIds(
      db,
      tracked.map(({ caseId }) => caseId),
    ),
    db
      .select({
        playerEventId: regroupingExits.playerEventId,
        playerId: regroupingExits.playerId,
        eventTypeId: regroupingExits.eventTypeId,
        overallSubrow: regroupingExits.overallSubrow,
        gapInForecastDirection: regroupingExits.gapInForecastDirection,
      })
      .from(regroupingExits),
    historicalCases(db),
    db
      .select({ playerId: followedPlayers.id, status: followedPlayers.status })
      .from(followedPlayers)
      .orderBy(asc(followedPlayers.displayNameNormalized), asc(followedPlayers.id)),
    rosterTypes(db),
  ]);
  return {
    eventTypes: types,
    players,
    trackedCases: tracked.map((item) =>
      tableCase(item, required(measures.get(item.caseId)), coOccurring),
    ),
    regroupingExits: exits,
    historicalCases: historical,
  };
}
