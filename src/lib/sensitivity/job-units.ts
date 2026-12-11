// The units of a recalculation job (CL-SEN-16; sensitivity-and-profiles.md sections 1.4 and
// 2.1): one player's cases and profiles, one type's trend, and the job's end, each written
// in the transaction of its unit with the job's cursor. Internal to the module: the runner
// of full-recalculation.ts locks the job, starts it, and calls the next unit.
import 'server-only';

import { eq } from 'drizzle-orm';

import { recalculationJobs } from '@/lib/db';
import { firstCoveredSeason } from '@/lib/games';
import { record } from '@/lib/journal';
import { ok } from '@/lib/result';
import { evaluatePlayer, evaluateTrend } from '@/lib/stats-engine';

import { writePlayerCases } from './case-store';
import { buildPlayerInput } from './inputs';
import { nextPlayer, nextTrendType } from './job-scopes';
import { writePlayerProfiles, writeTrends } from './profile-store';
import { trackedCaseTimings } from './tracked-case-timing';
import { buildTrendInput } from './trend-inputs';

import type { JobCursor } from './job-scopes';
import type { JobWrite } from './profile-rows';
import type { TimingFilter } from './tracked-case-timing';
import type { RecalculationJobRow, RegroupingReactions } from './types';
import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type {
  EngineParams,
  PlayerEvaluation,
  PlayerEvaluationInput,
  PlayerEventId,
  Precedence,
} from '@/lib/stats-engine';

/** Why no player can be evaluated: the statistics source, whose first season the inputs read, is not configured. */
export type SourceNotConfigured = Readonly<{ kind: 'not_configured' }>;

/** What a unit of a started job reads: its row, its cursor, its parameters and its instant. */
export type Unit = Readonly<{
  tx: Transaction;
  job: RecalculationJobRow;
  cursor: JobCursor;
  params: EngineParams;
  write: JobWrite;
}>;

/** A player's input and what the engine made of it. */
type Evaluated = Readonly<{ input: PlayerEvaluationInput; evaluation: PlayerEvaluation }>;

// The engine derives no precedence of its own yet: the events keep the one stored.
const NO_PRECEDENCES: ReadonlyMap<PlayerEventId, Precedence> = new Map();

/**
 * How the unit keeps the value versions (CL-SEN-18): the full job of cause `recalculation`,
 * the one that follows a withdrawal, a player-data deletion or a restore's re-application,
 * replaces them, dated from the waiting tracked cases of `filter`; every other appends.
 */
async function versionWrite(unit: Unit, filter: TimingFilter): Promise<JobWrite['versions']> {
  const { job, tx } = unit;
  return job.scope === 'full' && job.cause === 'recalculation'
    ? { kind: 'replace', trackedCases: await trackedCaseTimings(tx, filter) }
    : { kind: 'append' };
}

/**
 * Evaluates one player from the stored data with the job's parameters (SEN-36): none for a
 * player no longer followed.
 */
async function evaluated(
  unit: Unit,
  playerId: string,
): Promise<Result<Evaluated | null, SourceNotConfigured>> {
  const season = firstCoveredSeason();
  if (!season.ok) {
    return season;
  }
  const built = await buildPlayerInput(unit.tx, { playerId, firstCoveredSeason: season.value });
  if (!built.ok) {
    return ok(null);
  }
  const { input } = built.value;
  return ok({ input, evaluation: evaluatePlayer(input, unit.params) });
}

/**
 * Writes the player's profiles of every type, whatever types the job names, since his
 * cases were all written again and a case of one type can change with an event of another,
 * as two cases on one game are set aside together (SEN-06, SEN-34 item c, SEN-36). Gives
 * the number of profiles written or erased.
 */
async function profileUnit(unit: Unit, playerId: string, player: Evaluated): Promise<number> {
  const { input, evaluation } = player;
  const { profiles } = evaluation;
  const eventTypeIds = input.types.map(({ eventTypeId }) => eventTypeId);
  const versions = await versionWrite(unit, { playerId });
  const write = { ...unit.write, versions, playerId, eventTypeIds, profiles };
  const changed = await writePlayerProfiles(unit.tx, write);
  const kept = new Set(profiles.map(({ eventTypeId }) => eventTypeId));
  return profiles.length + changed.filter(({ eventTypeId }) => !kept.has(eventTypeId)).length;
}

/**
 * Evaluates one player and writes his cases with the `reactions`, then his profiles
 * (SEN-34, SEN-36, CL-SEN-16). Gives the number of profiles written or erased; a player no
 * longer followed gives none.
 */
async function playerUnit<E>(
  unit: Unit,
  playerId: string,
  reactions: readonly RegroupingReactions<E>[],
): Promise<Result<number, E | SourceNotConfigured>> {
  const player = await evaluated(unit, playerId);
  if (!player.ok || player.value === null) {
    return player.ok ? ok(0) : player;
  }
  const { cases } = player.value.evaluation;
  const results = { playerId, cases, precedences: NO_PRECEDENCES, cause: unit.job.cause };
  const written = await writePlayerCases(unit.tx, results, reactions);
  return written.ok ? ok(await profileUnit(unit, playerId, player.value)) : written;
}

/** Evaluates the general trend of one type from the stored cases and writes it (SEN-28, SEN-34, SEN-36). */
async function trendUnit(unit: Unit, eventTypeId: string): Promise<void> {
  const built = await buildTrendInput(unit.tx, eventTypeId);
  if (!built.ok) {
    return;
  }
  const trend = evaluateTrend(built.value.input, unit.params);
  const versions = await versionWrite(unit, { eventTypeId });
  await writeTrends(unit.tx, { ...unit.write, versions, trends: [{ eventTypeId, trend }] });
}

/** Saves where the job stands, for the next unit of whichever invocation (TRV-30). */
async function saveCursor(unit: Unit, cursor: JobCursor): Promise<void> {
  await unit.tx
    .update(recalculationJobs)
    .set({ progressCursor: JSON.stringify(cursor) })
    .where(eq(recalculationJobs.id, unit.job.id));
}

/**
 * Ends the job in this unit's transaction (CL-SEN-16, TRV-41, DSN-29): deletes it and
 * journals `profiles_recalculated` at the unit's instant with its cause and the number of
 * profiles it wrote or erased, naming no player and no type. Gives whether no job is left.
 */
async function isLastJobEnded(unit: Unit, cursor: JobCursor): Promise<boolean> {
  const { tx, job, write } = unit;
  await tx.delete(recalculationJobs).where(eq(recalculationJobs.id, job.id));
  await record(tx, {
    messageKey: 'profiles_recalculated',
    occurredAt: write.computedAt,
    params: { cause: job.cause, profileCount: cursor.profileCount },
  });
  const [left] = await tx.select({ id: recalculationJobs.id }).from(recalculationJobs).limit(1);
  return left === undefined;
}

/**
 * Does the unit of the job's next player, null when no player is left (CL-SEN-16); a
 * failed unit leaves the cursor on the player before, so that the next call retries his.
 */
async function nextPlayerUnit<E>(
  unit: Unit,
  reactions: readonly RegroupingReactions<E>[],
): Promise<Result<false, E | SourceNotConfigured> | null> {
  const { tx, job, cursor } = unit;
  const playerId = await nextPlayer(tx, job, cursor.after);
  if (playerId === null) {
    return null;
  }
  const counted = await playerUnit(unit, playerId, reactions);
  if (!counted.ok) {
    return counted;
  }
  const profileCount = cursor.profileCount + counted.value;
  await saveCursor(unit, { ...cursor, after: playerId, profileCount });
  return ok(false);
}

/**
 * Does the job's next unit in its transaction (CL-SEN-16, SEN-34, TRV-30): its next player;
 * else its next trend, the trends starting before the first type; and its end, in the unit
 * of its last trend, or alone when it has no trend left. Gives whether no job is left; a
 * failed reaction, or a statistics source not configured, is the answer, for the caller to
 * roll the unit back.
 */
export async function nextUnit<E>(
  unit: Unit,
  reactions: readonly RegroupingReactions<E>[],
): Promise<Result<boolean, E | SourceNotConfigured>> {
  const step = unit.cursor.phase === 'players' ? await nextPlayerUnit(unit, reactions) : null;
  if (step !== null) {
    return step;
  }
  let trends: JobCursor =
    unit.cursor.phase === 'trends' ? unit.cursor : { ...unit.cursor, phase: 'trends', after: null };
  const eventTypeId = await nextTrendType(unit.tx, trends);
  if (eventTypeId !== null) {
    await trendUnit(unit, eventTypeId);
    trends = { ...trends, after: eventTypeId };
    if ((await nextTrendType(unit.tx, trends)) !== null) {
      await saveCursor(unit, trends);
      return ok(false);
    }
  }
  return ok(await isLastJobEnded(unit, trends));
}
