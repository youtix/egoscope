// The tracking side of a case that a regrouping empties or a merge of two detected events
// removes (module map, section 2.5, tracking data model 1.6 and 1.8, CL-SUI-16): one function
// records the regrouping exit of a tracked case that goes after its game's start and moves its
// decisions to the case that takes them. The regrouping reaction calls it here; the merge in
// `merge-references.ts`. Each runs in its caller's transaction and calls no port.

import { and, asc, eq, inArray } from 'drizzle-orm';

import {
  cases,
  events,
  forecastVersions,
  games,
  regroupingExits,
  trackedCaseDecisions,
  trackedCases,
} from '@/lib/db';
import { ok } from '@/lib/result';
import { gapInForecastDirection, isPostTipOff, overallSubrowOf } from '@/lib/stats-engine';
import { now } from '@/lib/time';

import { followVersions, forecastAtStart, isFollowed } from './forecasts';
import { runReads } from './late-forecast';
import { versionOf } from './stored-forecast';
import { instantOf } from './stored-values';

import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { Regrouping } from '@/lib/sensitivity';
import type { CaseId, Forecast, PlayerEventId } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/**
 * A case that goes: its identifier, the events an exit may be tied to, in their order of
 * preference, and the case that takes its decisions when it is tracked.
 */
type LeavingCase = Readonly<{
  caseId: CaseId;
  tieCandidates: readonly PlayerEventId[];
  intoCaseId: CaseId;
}>;

// The origins of the events that an exit may be tied to, so that their erasure removes it.
const TIE_ORIGINS: readonly ('detected' | 'calendar')[] = ['detected', 'calendar'];

/** The tracked case of a case, with what its exit reads of the case and of its measured game. */
async function trackedOf(tx: Transaction, caseId: CaseId) {
  const [row] = await tx
    .select({
      tracked: trackedCases,
      playerId: cases.playerId,
      eventTypeId: cases.eventTypeId,
      createdAt: cases.createdAt,
      status: cases.status,
      statusReason: cases.statusReason,
      normalizedGap: cases.normalizedGap,
      measuredStartAt: games.scheduledStartAt,
    })
    .from(trackedCases)
    .innerJoin(cases, eq(cases.id, trackedCases.caseId))
    .leftJoin(games, eq(games.id, cases.measuredGameId))
    .where(eq(trackedCases.caseId, caseId));
  return row ?? null;
}

type LeavingTracked = NonNullable<Awaited<ReturnType<typeof trackedOf>>>;

/** The first of the candidates whose origin is detected or calendar-derived, null without one. */
async function tieOf(
  tx: Transaction,
  candidates: readonly PlayerEventId[],
): Promise<PlayerEventId | null> {
  const tieable = await tx
    .select({ id: events.id })
    .from(events)
    .where(and(inArray(events.id, [...candidates]), inArray(events.origin, [...TIE_ORIGINS])));
  const ids = new Set(tieable.map(({ id }) => id));
  return candidates.find((id) => ids.has(id)) ?? null;
}

/**
 * The forecast that the case had at its measured game's start by the freeze rule (SUI-09,
 * CL-SUI-16): its stored frozen or late forecast, which reads no history; otherwise that of its
 * stored versions, brought up to the history in force at `at` in memory as the refresh would,
 * when the refresh follows it.
 */
async function forecastAtExit(
  tx: Transaction,
  leaving: LeavingTracked,
  { startAt, at }: Readonly<{ startAt: EpochMs; at: EpochMs }>,
): Promise<Forecast | null> {
  const { tracked } = leaving;
  if (tracked.forecastState !== null) {
    return forecastAtStart(tracked, [], startAt);
  }
  const rows = await tx
    .select()
    .from(forecastVersions)
    .where(eq(forecastVersions.trackedCaseId, tracked.id))
    .orderBy(asc(forecastVersions.effectiveAt));
  const stored = rows.map((row) => versionOf(row));
  if (!isFollowed(leaving)) {
    return forecastAtStart(tracked, stored, startAt);
  }
  const run = { reads: runReads(tx, at), at };
  const { versions } = await followVersions(leaving, { stored, startAt }, run);
  return forecastAtStart(tracked, versions, startAt);
}

/**
 * Records the regrouping exit of a tracked case that goes once its measured game's last known
 * scheduled start has passed, at it included (SUI-17, CL-SUI-13, CL-SUI-16, CL-SUI-20): tied to
 * the first tie candidate that is detected or calendar-derived, none without one; with the
 * overall sub-row of its forecast at that start and, when it had both a gap and a forecast, the
 * gap in the forecast direction. A case without a measured game leaves none.
 */
async function recordExit(
  tx: Transaction,
  leaving: LeavingTracked,
  tieCandidates: readonly PlayerEventId[],
): Promise<void> {
  if (leaving.measuredStartAt === null) {
    return;
  }
  const startAt = instantOf(leaving.measuredStartAt);
  const at = now();
  if (!isPostTipOff(at, { measuredGameStartAt: startAt, expectedGameStartAt: null })) {
    return;
  }
  const tie = await tieOf(tx, tieCandidates);
  if (tie === null) {
    return;
  }
  const forecast = await forecastAtExit(tx, leaving, { startAt, at });
  const { normalizedGap } = leaving;
  await tx.insert(regroupingExits).values({
    playerEventId: tie,
    playerId: leaving.playerId,
    eventTypeId: leaving.eventTypeId,
    overallSubrow: overallSubrowOf(forecast),
    gapInForecastDirection:
      forecast === null || normalizedGap === null
        ? null
        : gapInForecastDirection(normalizedGap, forecast.direction),
  });
}

/**
 * Moves the decisions of the tracked case `fromTrackedCaseId` to the tracked case of
 * `intoCaseId`, when it has one, by their tracked case alone, so that each keeps its
 * identifier, its place in the order of recording and the start it recorded (CL-SUI-10,
 * CL-SUI-19).
 */
async function moveDecisions(
  tx: Transaction,
  fromTrackedCaseId: number,
  intoCaseId: CaseId,
): Promise<void> {
  const [into] = await tx
    .select({ id: trackedCases.id })
    .from(trackedCases)
    .where(eq(trackedCases.caseId, intoCaseId));
  if (into === undefined) {
    return;
  }
  await tx
    .update(trackedCaseDecisions)
    .set({ trackedCaseId: into.id })
    .where(eq(trackedCaseDecisions.trackedCaseId, fromTrackedCaseId));
}

/**
 * What tracking keeps of a case that goes, before the core deletes it with its tracked rows
 * (SUI-17, CL-SUI-10, CL-SUI-16, CL-SUI-19): when the case is tracked, its regrouping exit
 * once its measured game's start has passed, then its decisions moved to the tracked case of
 * `intoCaseId`, whatever that start. A regrouping and a merge both run it, so that they leave
 * the same exit and the same decisions.
 */
export async function leaveCase(
  tx: Transaction,
  { caseId, tieCandidates, intoCaseId }: LeavingCase,
): Promise<void> {
  const leaving = await trackedOf(tx, caseId);
  if (leaving === null) {
    return;
  }
  await recordExit(tx, leaving, tieCandidates);
  await moveDecisions(tx, leaving.tracked.id, intoCaseId);
}

/**
 * The regrouping reaction of tracking (SUI-17, CL-SUI-16, module map, section 1.10), run while
 * the emptied case and its gap are still readable and its events have already moved: the
 * emptied tracked case's exit, tied to the earliest-recorded of its events that is detected or
 * calendar-derived, wherever that event went, and its decisions moved to the surviving case
 * when that case is tracked. Nothing fails as a value.
 */
export async function moveCaseReferences(
  tx: Transaction,
  regrouping: Regrouping,
): Promise<Result<undefined, never>> {
  await leaveCase(tx, {
    caseId: regrouping.emptiedCaseId,
    tieCandidates: regrouping.emptiedEventIds,
    intoCaseId: regrouping.survivingCaseId,
  });
  return ok(undefined);
}
