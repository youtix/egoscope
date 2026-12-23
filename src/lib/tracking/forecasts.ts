// The forecast of the tracked cases (module map, section 2.5): the versions that a case gets
// while it awaits its measured game, derived from the core's historical-only value history, its
// freeze once that game is established, then the late forecast of `late-forecast.ts` (SUI-08 to
// SUI-10, CL-SUI-03, CL-SUI-05, CL-SUI-17, CL-SUI-18, CL-SEN-18).

import { asc, eq, inArray, isNull } from 'drizzle-orm';

import { cases, forecastVersions, trackedCases } from '@/lib/db';
import { isMeasuredGameEstablished } from '@/lib/sensitivity';
import { frozenForecast, isAwaitingLateForecast } from '@/lib/stats-engine';
import { now, toEpochMs } from '@/lib/time';

import { versionRow } from './create';
import { gamesOfCases } from './expected-games';
import { chosenColumns, runReads, settleLateForecasts, wasDataAvailableAt } from './late-forecast';
import { frozenOf, versionOf } from './stored-forecast';
import { instantOf, required } from './stored-values';
import { versionChange, versionsAfter } from './version-change';

import type { CaseGames } from './expected-games';
import type { RunReads } from './late-forecast';
import type { StoredForecastVersion } from './stored-forecast';
import type { TrackedCaseRow } from './types';
import type { VersionChange } from './version-change';
import type { Transaction } from '@/lib/db';
import type { Forecast, ForecastVersion } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/** What one refresh wrote, by kind, for the report of its run (SUI-09, SUI-10). */
export type ForecastRefresh = Readonly<{
  versionsAdded: number;
  versionsRemoved: number;
  frozen: number;
  frozenWithoutForecast: number;
  late: number;
  lateWithoutForecast: number;
}>;

/**
 * The forecast that a tracked case had at a scheduled start (SUI-09, SUI-10, CL-SUI-03,
 * CL-SUI-16, CL-SUI-18): its stored frozen or late forecast once one is chosen, none for a
 * stored `none`; otherwise that of its last version strictly before the start, none without
 * one. The freeze and the regrouping exit both read it, so that the rule exists once.
 */
export function forecastAtStart(
  tracked: TrackedCaseRow,
  versions: readonly ForecastVersion[],
  scheduledStartAt: EpochMs,
): Forecast | null {
  const stored = frozenOf(tracked);
  if (stored !== null) {
    return stored.state === 'none' ? null : stored.forecast;
  }
  const chosen = frozenForecast(versions, scheduledStartAt);
  return chosen.state === 'frozen' ? chosen.forecast : null;
}

/** The unfrozen tracked cases, which the partial index `tracked_cases_unfrozen_idx` serves. */
async function unfrozenCases(tx: Transaction) {
  return tx
    .select({
      tracked: trackedCases,
      playerId: cases.playerId,
      eventTypeId: cases.eventTypeId,
      createdAt: cases.createdAt,
      status: cases.status,
      statusReason: cases.statusReason,
      measuredGameId: cases.measuredGameId,
    })
    .from(trackedCases)
    .innerJoin(cases, eq(cases.id, trackedCases.caseId))
    .where(isNull(trackedCases.forecastState));
}

type UnfrozenCase = Awaited<ReturnType<typeof unfrozenCases>>[number];

/** The stored versions of the tracked cases, by tracked-case identifier, oldest first. */
async function storedVersionsOf(
  tx: Transaction,
  trackedCaseIds: readonly number[],
): Promise<ReadonlyMap<number, readonly StoredForecastVersion[]>> {
  const rows = await tx
    .select()
    .from(forecastVersions)
    .where(inArray(forecastVersions.trackedCaseId, [...trackedCaseIds]))
    .orderBy(asc(forecastVersions.effectiveAt));
  const grouped = Map.groupBy(rows, ({ trackedCaseId }) => trackedCaseId);
  return new Map([...grouped].map(([id, ofCase]) => [id, ofCase.map((row) => versionOf(row))]));
}

/** What the refresh reads of an unfrozen case to follow it: its pair, its creation and its status. */
export type FollowedSubject = Pick<
  UnfrozenCase,
  'playerId' | 'eventTypeId' | 'createdAt' | 'status' | 'statusReason'
>;

/**
 * Whether the refresh follows an unfrozen case (SUI-09, CL-SUI-03): while it awaits its measured
 * game, and once file 08 has established that game, until its freeze. A case that left
 * `awaiting_game` without an established game gets no version and keeps those it has, which the
 * daily purge no longer keeps the history of, until it awaits a game again or file 08
 * establishes one; nothing is chosen for it before (CL-SUI-21). The regrouping exit asks the
 * same of the case it records (CL-SUI-16).
 */
export function isFollowed(one: Pick<FollowedSubject, 'status' | 'statusReason'>): boolean {
  return one.status === 'awaiting_game' || isMeasuredGameEstablished(one);
}

/**
 * The start of a tracked case's game: its measured game's last known scheduled start, else its
 * expected game's, null while neither is known (SUI-03, SUI-09, CL-SUI-13).
 */
export function startOf(games: CaseGames): EpochMs | null {
  return (games.measuredGame ?? games.expectedGame)?.scheduledStartAt ?? null;
}

/** Writes the changes of the cases' versions in two statements, the rows that go first (SUI-09). */
async function writeChanges(
  tx: Transaction,
  changes: readonly Readonly<{ trackedCaseId: number; change: VersionChange }>[],
): Promise<void> {
  const removedIds = changes.flatMap(({ change }) => change.removed.map(({ id }) => id));
  if (removedIds.length > 0) {
    await tx.delete(forecastVersions).where(inArray(forecastVersions.id, removedIds));
  }
  const rows = changes.flatMap(({ trackedCaseId, change }) =>
    change.added.map(({ effectiveAt, forecast }) =>
      versionRow(trackedCaseId, toEpochMs(effectiveAt), forecast),
    ),
  );
  if (rows.length > 0) {
    await tx.insert(forecastVersions).values(rows);
  }
}

/** An unfrozen case with its games and its versions once brought up to the history. */
type FollowedCase = Readonly<{
  one: UnfrozenCase;
  games: CaseGames;
  change: VersionChange;
  versions: readonly ForecastVersion[];
}>;

/** What a run brings the cases up to: its reads and its instant. */
type FollowRun = Readonly<{ reads: RunReads; at: EpochMs }>;

/**
 * The `stored` versions of a followed case brought up to the history in force at the run, against
 * the start of its game, null while none is known (SUI-09, CL-SEN-18, CL-SUI-16): the change
 * that the refresh writes, and the versions that it leaves. The refresh writes the change; the
 * regrouping exit reads the versions in memory, so that its forecast never depends on when game
 * tracking last ran.
 */
export async function followVersions(
  one: FollowedSubject,
  {
    stored,
    startAt,
  }: Readonly<{ stored: readonly StoredForecastVersion[]; startAt: EpochMs | null }>,
  { reads, at }: FollowRun,
): Promise<Readonly<{ change: VersionChange; versions: readonly ForecastVersion[] }>> {
  const history = await reads.historyOf(one);
  const change = versionChange(stored, history, {
    createdAt: instantOf(one.createdAt),
    startAt,
    at,
  });
  return { change, versions: versionsAfter(stored, change) };
}

/** One unfrozen case, its `stored` versions brought up to the history in force at the run (SUI-09, CL-SEN-18). */
async function followOne(
  one: UnfrozenCase,
  { stored, games }: Readonly<{ stored: readonly StoredForecastVersion[]; games: CaseGames }>,
  run: FollowRun,
): Promise<FollowedCase> {
  const followed = await followVersions(one, { stored, startAt: startOf(games) }, run);
  return { one, games, ...followed };
}

/** Brings the versions of every followed case up to the history in force at `at`, and writes their changes. */
async function followAll(
  tx: Transaction,
  reads: RunReads,
  at: EpochMs,
): Promise<readonly FollowedCase[]> {
  const everyUnfrozen = await unfrozenCases(tx);
  const unfrozen = everyUnfrozen.filter((one) => isFollowed(one));
  if (unfrozen.length === 0) {
    return [];
  }
  const run = { reads, at };
  const games = await gamesOfCases(
    tx,
    unfrozen.map(({ tracked, playerId, measuredGameId }) => ({
      caseId: tracked.caseId,
      playerId,
      measuredGameId,
    })),
  );
  const stored = await storedVersionsOf(
    tx,
    unfrozen.map(({ tracked }) => tracked.id),
  );
  const followed: FollowedCase[] = [];
  for (const one of unfrozen) {
    const ofCase = {
      stored: stored.get(one.tracked.id) ?? [],
      games: required(games.get(one.tracked.caseId)),
    };
    followed.push(await followOne(one, ofCase, run));
  }
  await writeChanges(
    tx,
    followed.map(({ one, change }) => ({ trackedCaseId: one.tracked.id, change })),
  );
  return followed;
}

/** The state that a freeze gives a forecast: chosen from a version, or none. */
type FreezeState = 'frozen' | 'none';

/**
 * Freezes the forecast of a case whose measured game is established, against that game's
 * scheduled start (SUI-09, SUI-10, CL-SUI-03, CL-SUI-05, CL-SUI-18): the forecast of the last
 * version strictly before it; otherwise none, source `none`, awaiting a late forecast only when
 * a version without forecast preceded the start and the pair's data was not available then, a
 * flag decided once.
 */
async function freezeCase(
  tx: Transaction,
  {
    one,
    versions,
    startAt,
  }: Readonly<{ one: UnfrozenCase; versions: readonly ForecastVersion[]; startAt: EpochMs }>,
  reads: RunReads,
): Promise<FreezeState> {
  const forecast = forecastAtStart(one.tracked, versions, startAt);
  if (forecast !== null) {
    await tx
      .update(trackedCases)
      .set(chosenColumns('frozen', forecast, startAt))
      .where(eq(trackedCases.id, one.tracked.id));
    return 'frozen';
  }
  const { playerId, eventTypeId } = one;
  const isResearched = await reads.isResearched(eventTypeId);
  const isAvailable = await wasDataAvailableAt(
    tx,
    { playerId, eventTypeId, isResearched },
    startAt,
  );
  await tx
    .update(trackedCases)
    .set({
      forecastState: 'none',
      forecastSource: 'none',
      forecastFrozenAt: new Date(startAt),
      awaitingLateForecast: isAwaitingLateForecast(versions, startAt, isAvailable),
    })
    .where(eq(trackedCases.id, one.tracked.id));
  return 'none';
}

/** Freezes every followed case whose measured game is established, and gives the state of each freeze. */
async function freezeEstablished(
  tx: Transaction,
  followed: readonly FollowedCase[],
  reads: RunReads,
): Promise<readonly FreezeState[]> {
  const states: FreezeState[] = [];
  for (const { one, games, versions } of followed) {
    if (!isMeasuredGameEstablished(one)) {
      continue;
    }
    // An established case always has its measured game (`cases_measured_game_check`).
    const startAt = required(games.measuredGame).scheduledStartAt;
    states.push(await freezeCase(tx, { one, versions, startAt }, reads));
  }
  return states;
}

/** The number of versions that the changes add or remove. */
function countOf(followed: readonly FollowedCase[], kind: keyof VersionChange): number {
  return followed.reduce((total, { change }) => total + change[kind].length, 0);
}

/**
 * Refreshes, in the caller's transaction, the forecasts of the tracked cases at the instant of
 * the job (SUI-08 to SUI-10, CL-SUI-03, CL-SUI-05, CL-SUI-17, CL-SUI-18, CL-SEN-18). The
 * versions of every unfrozen case that awaits its measured game, or has it established, follow
 * the historical-only profile of its pair and trend of its type, each value version judged at
 * the instant of the job that wrote it, whatever the timing of the run (`versionChange`): they
 * are derived again from its creation instant while its game has not started, or none is
 * known, from a history that holds the values in force since then, and for a replacement whose
 * job came before the start and dated a version back to that creation; otherwise they stay, a
 * later change being added at its own instant and a replacement whose job came at the start or
 * after at that job's instant, so that no value computed after the start reaches an instant
 * before it. A case whose measured game is
 * established is then frozen against its scheduled start, and every case that awaits a late
 * forecast gets it once its pair's data is ready. Gives the counts of what it wrote.
 */
export async function refreshForecasts(tx: Transaction): Promise<ForecastRefresh> {
  const at = now();
  const reads = runReads(tx, at);
  const followed = await followAll(tx, reads, at);
  const frozen = await freezeEstablished(tx, followed, reads);
  const late = await settleLateForecasts(tx, at, reads);
  return {
    versionsAdded: countOf(followed, 'added'),
    versionsRemoved: countOf(followed, 'removed'),
    frozen: frozen.filter((state) => state === 'frozen').length,
    frozenWithoutForecast: frozen.filter((state) => state === 'none').length,
    ...late,
  };
}
