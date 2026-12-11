// The forecast of the tracked cases (module map, section 2.5): the versions that a case gets
// while its forecast is not chosen, derived from the core's historical-only value history, its
// freeze once its measured game is established, then the late forecast of `late-forecast.ts`
// (SUI-08 to SUI-10, CL-SUI-03, CL-SUI-05, CL-SUI-17, CL-SUI-18, CL-SEN-18).

import { asc, eq, inArray, isNull } from 'drizzle-orm';

import { cases, forecastVersions, trackedCases } from '@/lib/db';
import {
  forecastAt,
  frozenForecast,
  isAwaitingLateForecast,
  forecastVersions as versionsOfHistory,
} from '@/lib/stats-engine';
import { now, toEpochMs } from '@/lib/time';

import { versionRow } from './create';
import { gamesOfCases } from './expected-games';
import { chosenColumns, runReads, settleLateForecasts, wasDataAvailableAt } from './late-forecast';
import { frozenOf, versionOf } from './stored-forecast';
import { instantOf, required } from './stored-values';

import type { CaseGames } from './expected-games';
import type { RunReads } from './late-forecast';
import type { StoredForecastVersion } from './stored-forecast';
import type { TrackedCaseRow } from './types';
import type { Transaction } from '@/lib/db';
import type { CaseStatus, CaseStatusReason } from '@/lib/sensitivity';
import type { Forecast, ForecastHistory, ForecastVersion } from '@/lib/stats-engine';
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

// The states of a case whose measured game is established, a final game that he played
// (CL-SEN-05 steps 6 to 10): measured or excluded, or held at that game's baseline or box
// score. "Statistics pending" is left out: the walk also stops there at a game not yet final.
const ESTABLISHED_STATUSES: ReadonlySet<CaseStatus> = new Set(['measured', 'excluded']);
const ESTABLISHED_REASONS: ReadonlySet<CaseStatusReason> = new Set([
  'baseline_building',
  'insufficient_baseline',
  'box_score_incomplete',
  'box_score_suspect',
]);

/** A change of a case's stored versions: the rows that go and the versions that come. */
type VersionChange = Readonly<{
  removed: readonly StoredForecastVersion[];
  added: readonly ForecastVersion[];
}>;

const NO_CHANGE: VersionChange = { removed: [], added: [] };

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

/** A forecast written field by field, `none` without one, to compare stored and derived versions. */
function forecastKey(forecast: Forecast | null): string {
  if (forecast === null) {
    return 'none';
  }
  const { source, level, direction, announcedMeanGap, caseCount, profileConfidence } = forecast;
  return [source, level, direction, announcedMeanGap, caseCount, profileConfidence].join(' ');
}

/** A version written with its instant and its forecast. */
function versionKey(version: ForecastVersion): string {
  return `${String(version.effectiveAt)} ${forecastKey(version.forecast)}`;
}

/** Whether two lists hold the same versions, in the same order. */
function isSameList(left: readonly ForecastVersion[], right: readonly ForecastVersion[]): boolean {
  const keys = (versions: readonly ForecastVersion[]) =>
    versions.map((version) => versionKey(version)).join('\n');
  return keys(left) === keys(right);
}

/**
 * The stored versions made equal to those the history derives, for a case whose game has not
 * started or is not known (SUI-09, CL-SEN-18, CL-SUI-17): in the ordinary case only the new
 * versions come, since value versions are never updated; after a replacement of the values,
 * the versions that the new history no longer gives go.
 */
function rederived(
  stored: readonly StoredForecastVersion[],
  derived: readonly ForecastVersion[],
): VersionChange {
  const storedKeys = new Set(stored.map((version) => versionKey(version)));
  const derivedKeys = new Set(derived.map((version) => versionKey(version)));
  return {
    removed: stored.filter((version) => !derivedKeys.has(versionKey(version))),
    added: derived.filter((version) => !storedKeys.has(versionKey(version))),
  };
}

/**
 * The versions that a case whose game has started gets, its stored ones kept since the freeze
 * reads the last one before that start (SUI-09, CL-SUI-03, CL-SEN-18, CL-SUI-17): when the
 * history still gives every stored version, those that it gives later, each at its own instant;
 * otherwise its values were replaced, and the case gets one version at `at` when the forecast in
 * force changes. A case with no version gets none.
 */
function extended(
  stored: readonly StoredForecastVersion[],
  derived: readonly ForecastVersion[],
  { inForce, at }: Readonly<{ inForce: Forecast | null; at: EpochMs }>,
): VersionChange {
  const last = stored.at(-1);
  if (last === undefined) {
    return NO_CHANGE;
  }
  const known = derived.filter(({ effectiveAt }) => effectiveAt <= last.effectiveAt);
  if (isSameList(known, stored)) {
    return {
      removed: [],
      added: derived.filter(({ effectiveAt }) => effectiveAt > last.effectiveAt),
    };
  }
  return forecastKey(inForce) === forecastKey(last.forecast)
    ? NO_CHANGE
    : { removed: [], added: [{ effectiveAt: at, forecast: inForce }] };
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

/** Whether the case's measured game is established, a final game that he played (SUI-18, CL-SEN-05). */
function isEstablished({ status, statusReason }: UnfrozenCase): boolean {
  return (
    ESTABLISHED_STATUSES.has(status) ||
    (statusReason !== null && ESTABLISHED_REASONS.has(statusReason))
  );
}

/**
 * The start of a tracked case's game: its measured game's last known scheduled start, else its
 * expected game's, null while neither is known (SUI-03, SUI-09, CL-SUI-13).
 */
export function startOf(games: CaseGames): EpochMs | null {
  return (games.measuredGame ?? games.expectedGame)?.scheduledStartAt ?? null;
}

/** The change that the history gives the stored versions of a case whose game starts at `startAt` (SUI-09, CL-SUI-17). */
function changeOf(
  one: UnfrozenCase,
  stored: readonly StoredForecastVersion[],
  {
    history,
    startAt,
    at,
  }: Readonly<{ history: ForecastHistory; startAt: EpochMs | null; at: EpochMs }>,
): VersionChange {
  const derived = versionsOfHistory(history, instantOf(one.createdAt));
  return startAt !== null && startAt <= at
    ? extended(stored, derived, { inForce: forecastAt(history, at), at })
    : rederived(stored, derived);
}

/** Writes the changes of the cases' versions in two statements, the rows that go first (SUI-09). */
async function writeChanges(
  tx: Transaction,
  changes: readonly Readonly<{ trackedCaseId: number; change: VersionChange }>[],
): Promise<void> {
  const removedIds = changes.flatMap(({ change }) => change.removed.map(({ id }) => id));
  await tx.delete(forecastVersions).where(inArray(forecastVersions.id, removedIds));
  const rows = changes.flatMap(({ trackedCaseId, change }) =>
    change.added.map(({ effectiveAt, forecast }) =>
      versionRow(trackedCaseId, toEpochMs(effectiveAt), forecast),
    ),
  );
  if (rows.length > 0) {
    await tx.insert(forecastVersions).values(rows);
  }
}

/** The versions that a case holds once its change is written. */
function versionsAfter(
  stored: readonly StoredForecastVersion[],
  { removed, added }: VersionChange,
): readonly ForecastVersion[] {
  return [...stored.filter((version) => !removed.includes(version)), ...added];
}

/** An unfrozen case with its games and its versions once brought up to the history. */
type FollowedCase = Readonly<{
  one: UnfrozenCase;
  games: CaseGames;
  change: VersionChange;
  versions: readonly ForecastVersion[];
}>;

/** Brings the versions of every unfrozen case up to the history in force at `at`, and writes their changes. */
async function followAll(
  tx: Transaction,
  reads: RunReads,
  at: EpochMs,
): Promise<readonly FollowedCase[]> {
  const unfrozen = await unfrozenCases(tx);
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
    const ofCase = stored.get(one.tracked.id) ?? [];
    const caseGames = required(games.get(one.tracked.caseId));
    const history = await reads.historyOf(one);
    const change = changeOf(one, ofCase, { history, startAt: startOf(caseGames), at });
    followed.push({ one, games: caseGames, change, versions: versionsAfter(ofCase, change) });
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
    if (!isEstablished(one)) {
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
 * the job (SUI-08 to SUI-10, CL-SUI-03, CL-SUI-05, CL-SUI-17, CL-SUI-18, CL-SEN-18). Every
 * unfrozen case's versions follow the historical-only profile of its pair and trend of its type,
 * each version at the instant of the change that gave it, whatever the timing of the run: while
 * its game has not started, or none is known, they are derived again from its creation instant,
 * which also replaces them after a full recalculation has replaced the values by one version;
 * once that game has started, they stay, and only a later change, or after a replacement one
 * version at the job's instant, is added. A case whose measured game is first established is
 * then frozen against its scheduled start, and every case that awaits a late forecast gets it
 * once its pair's data is ready. Gives the counts of what it wrote.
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
