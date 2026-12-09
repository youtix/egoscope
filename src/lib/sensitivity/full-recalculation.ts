// The runner of the recalculation jobs (CL-SEN-16; sensitivity-and-profiles.md sections 1.4
// and 2.1; module map, section 4, task `recalculation`): one job at a time in the order
// recorded, player by player, then trend by trend, each unit in a transaction of its own
// with the job's cursor, so that a job spans invocations and resumes where its last unit
// ended; and the operations around it: a full job's request and the instant the task is due.
import 'server-only';

import { asc, desc, eq, sql, TransactionRollbackError } from 'drizzle-orm';

import { parameterSnapshots, recalculationJobs } from '@/lib/db';
import { firstCoveredSeason } from '@/lib/games';
import { record } from '@/lib/journal';
import { snapshotCalculationParams } from '@/lib/params';
import { ok } from '@/lib/result';
import { evaluatePlayer, evaluateTrend } from '@/lib/stats-engine';
import { now } from '@/lib/time';

import { writePlayerCases } from './case-store';
import { snapshotParams } from './engine-params';
import { buildPlayerInput } from './inputs';
import { nextPlayer, nextTrendType, readCursor, startCursor } from './job-scopes';
import { writePlayerProfiles, writeTrends } from './profile-store';
import { requestRecalculation } from './recalculate';
import { trackedCaseTimings } from './tracked-case-timing';
import { buildTrendInput } from './trend-inputs';

import type { JobCursor } from './job-scopes';
import type { JobWrite } from './profile-rows';
import type { RecalculationCause } from './recalculate';
import type { TimingFilter } from './tracked-case-timing';
import type { RecalculationJobRow, RegroupingReactions } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { Err, Result } from '@/lib/result';
import type {
  EngineParams,
  PlayerEvaluation,
  PlayerEvaluationInput,
  PlayerEventId,
  Precedence,
} from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/**
 * The part of the scheduler's run context that the runner reads, so that the context of a
 * task run is assignable to it: the connection of the pass, never a transaction, and the
 * end of the run's budget.
 */
export type RecalculationContext = Readonly<{
  db: Database;
  budget: Readonly<{ endsAt: EpochMs }>;
}>;

/** What a call leaves: a job remains, with the progress mark of the job it worked on, or none does. */
export type RecalculationProgress =
  Readonly<{ kind: 'more'; cursor: string }> | Readonly<{ kind: 'done' }>;

/** Why no player can be evaluated: the statistics source, whose first season the inputs read, is not configured. */
export type SourceNotConfigured = Readonly<{ kind: 'not_configured' }>;

/** What one unit gave: no job left, a job held by another invocation, or a unit done. */
type Step =
  | Readonly<{ kind: 'done' }>
  | Readonly<{ kind: 'held'; jobId: number }>
  | Readonly<{ kind: 'advanced'; jobId: number; isNoneLeft: boolean }>;

/** What a unit of a started job reads: its row, its cursor, its parameters and its instant. */
type Unit = Readonly<{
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

/** The running job, else the oldest pending one, locked for this unit; none when no job is left. */
async function lockedJob(tx: Transaction): Promise<RecalculationJobRow | undefined> {
  const [job] = await tx
    .select()
    .from(recalculationJobs)
    .orderBy(desc(sql`${recalculationJobs.status} = 'running'`), asc(recalculationJobs.id))
    .limit(1)
    .for('update');
  return job;
}

/**
 * The snapshot of the calculation parameters that the running job took when it started,
 * and its parameters, so that a parameter saved meanwhile changes nothing before its own
 * job runs (SEN-36, TRV-35). A running job without one is a bug, thrown.
 */
async function snapshotOf(
  tx: Transaction,
  jobId: number,
): Promise<Readonly<{ id: number; params: EngineParams }>> {
  const [snapshot] = await tx
    .select({ id: parameterSnapshots.id, values: parameterSnapshots.values })
    .from(parameterSnapshots)
    .innerJoin(recalculationJobs, eq(recalculationJobs.parameterSnapshotId, parameterSnapshots.id))
    .where(eq(recalculationJobs.id, jobId));
  if (snapshot === undefined) {
    throw new Error(`The running recalculation job ${String(jobId)} has no parameter snapshot.`);
  }
  return { id: snapshot.id, params: snapshotParams(snapshot.values) };
}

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
 * Writes the player's profiles of the types the job covers, every type of his when it names
 * none (SEN-34), and gives the number of profiles written or erased.
 */
async function profileUnit(unit: Unit, playerId: string, player: Evaluated): Promise<number> {
  const { input, evaluation } = player;
  const covered = unit.job.eventTypeIds ?? input.types.map(({ eventTypeId }) => eventTypeId);
  const profiles = evaluation.profiles.filter(({ eventTypeId }) => covered.includes(eventTypeId));
  const versions = await versionWrite(unit, { playerId });
  const write = { ...unit.write, versions, playerId, eventTypeIds: covered, profiles };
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

/** Evaluates the general trend of one type from the stored cases and writes it (SEN-28, SEN-34). */
async function trendUnit(unit: Unit, eventTypeId: string): Promise<void> {
  const built = await buildTrendInput(unit.tx, eventTypeId);
  if (!built.ok) {
    return;
  }
  const trend = evaluateTrend(built.value.input, unit.params);
  const versions = await versionWrite(unit, { eventTypeId });
  await writeTrends(unit.tx, { ...unit.write, versions, trends: [{ eventTypeId, trend }] });
}

/**
 * Ends the job in this unit's transaction (CL-SEN-16, TRV-41, DSN-29): deletes it and
 * journals its end with its cause and the profiles it wrote or erased, naming no player
 * and no type. Gives whether no job is left.
 */
async function isLastJobEnded(unit: Unit): Promise<boolean> {
  const { tx, job, cursor, write } = unit;
  await tx.delete(recalculationJobs).where(eq(recalculationJobs.id, job.id));
  await record(tx, {
    messageKey: 'profiles_recalculated',
    occurredAt: write.computedAt,
    params: { cause: job.cause, profileCount: cursor.profileCount },
  });
  const [left] = await tx.select({ id: recalculationJobs.id }).from(recalculationJobs).limit(1);
  return left === undefined;
}

/** Saves where the job stands and its lease, to the end of this invocation's budget (TRV-30). */
async function saveCursor(unit: Unit, cursor: JobCursor, leaseEndsAt: EpochMs): Promise<void> {
  await unit.tx
    .update(recalculationJobs)
    .set({ progressCursor: JSON.stringify(cursor), leaseExpiresAt: new Date(leaseEndsAt) })
    .where(eq(recalculationJobs.id, unit.job.id));
}

/** Does the unit of the job's next player, none when no player is left (CL-SEN-16). */
async function nextPlayerUnit<E>(
  unit: Unit,
  endsAt: EpochMs,
  reactions: readonly RegroupingReactions<E>[],
): Promise<Result<Step, E | SourceNotConfigured> | null> {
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
  await saveCursor(unit, { ...cursor, after: playerId, profileCount }, endsAt);
  return ok({ kind: 'advanced', jobId: job.id, isNoneLeft: false });
}

/** Does the job's next unit: its next player, else its next trend, else its end. */
async function nextUnit<E>(
  unit: Unit,
  endsAt: EpochMs,
  reactions: readonly RegroupingReactions<E>[],
): Promise<Result<Step, E | SourceNotConfigured>> {
  const jobId = unit.job.id;
  const step =
    unit.cursor.phase === 'players' ? await nextPlayerUnit(unit, endsAt, reactions) : null;
  if (step !== null) {
    return step;
  }
  const trends: JobCursor =
    unit.cursor.phase === 'trends' ? unit.cursor : { ...unit.cursor, phase: 'trends', after: null };
  const eventTypeId = await nextTrendType(unit.tx, trends);
  if (eventTypeId === null) {
    return ok({
      kind: 'advanced',
      jobId,
      isNoneLeft: await isLastJobEnded({ ...unit, cursor: trends }),
    });
  }
  await trendUnit(unit, eventTypeId);
  await saveCursor(unit, { ...trends, after: eventTypeId }, endsAt);
  return ok({ kind: 'advanced', jobId, isNoneLeft: false });
}

/**
 * Starts a pending job (CL-SEN-16, SEN-36): running from `at`, with the snapshot of the
 * calculation parameters in force and its first cursor. Gives the job as it now is.
 */
async function started(
  tx: Transaction,
  job: RecalculationJobRow,
  at: EpochMs,
): Promise<RecalculationJobRow> {
  const parameterSnapshotId = await snapshotCalculationParams(tx);
  const cursor = await startCursor(tx, job);
  const begun = {
    status: 'running',
    startedAt: new Date(at),
    parameterSnapshotId,
    progressCursor: JSON.stringify(cursor),
  } as const;
  await tx.update(recalculationJobs).set(begun).where(eq(recalculationJobs.id, job.id));
  return { ...job, ...begun };
}

/** Whether another invocation holds the job: a lease not of this invocation runs past `at` (TRV-30). */
function isHeldElsewhere(job: RecalculationJobRow, heldJobId: number | null, at: EpochMs): boolean {
  const lease = job.leaseExpiresAt;
  return lease !== null && job.id !== heldJobId && lease.getTime() > at;
}

/**
 * The unit of the locked job at the instant `at`, read once for the unit: the job, started
 * when pending, its snapshot's parameters and its cursor (SEN-36, CL-SEN-16).
 */
async function unitOf(tx: Transaction, locked: RecalculationJobRow, at: EpochMs): Promise<Unit> {
  const job = locked.status === 'pending' ? await started(tx, locked, at) : locked;
  const snapshot = await snapshotOf(tx, job.id);
  const write = {
    computedAt: at,
    parameterSnapshotId: snapshot.id,
    causeOf: () => job.cause,
    versions: { kind: 'append' },
  } as const;
  return { tx, job, cursor: readCursor(job.progressCursor), params: snapshot.params, write };
}

/**
 * One unit in a transaction of its own: the job it locks, started when pending, then its
 * next unit; a job running under another invocation's lease is left as it is. A failure
 * rolls the unit back whole.
 */
async function runUnit<E>(
  ctx: RecalculationContext,
  reactions: readonly RegroupingReactions<E>[],
  heldJobId: number | null,
): Promise<Result<Step, E | SourceNotConfigured>> {
  let failure: Err<E | SourceNotConfigured> | undefined;
  try {
    return await ctx.db.transaction(async (tx) => {
      const at = now();
      const locked = await lockedJob(tx);
      if (locked === undefined) {
        return ok({ kind: 'done' });
      }
      if (isHeldElsewhere(locked, heldJobId, at)) {
        return ok({ kind: 'held', jobId: locked.id });
      }
      const step = await nextUnit(await unitOf(tx, locked, at), ctx.budget.endsAt, reactions);
      if (!step.ok) {
        failure = step;
        tx.rollback();
      }
      return step;
    });
  } catch (error) {
    // The driver signals the rollback asked above with this error, and the failure is the answer.
    if (failure !== undefined && error instanceof TransactionRollbackError) {
      return failure;
    }
    throw error;
  }
}

/**
 * Runs the recalculation jobs (CL-SEN-16, SEN-34, SEN-36, TRV-30; sensitivity-and-profiles.md
 * sections 1.4 and 2.1), one at a time: the running job, else the oldest pending one,
 * started with the snapshot of the calculation parameters in force; a job running under
 * the lease of another invocation is left to it, and one whose lease has passed is taken
 * over, the lease of a unit running to the end of its invocation's budget. A job goes unit
 * by unit, each in a transaction of its own at its own instant: each player it covers, in
 * ascending identifier, his cases written with the `reactions` (module map, section 1.10)
 * and his profiles of the types it covers; then the trend of each of its types; then its
 * end, which deletes it and journals `profiles_recalculated` with its cause and the number
 * of profiles it wrote or erased, naming no player and no type (TRV-41, DSN-29). A full job
 * covers every followed player and every type; a job of players, those players, of the
 * types it names or of all their types, then the trends of its types, else of their
 * profiles, cases and events when it starts. Its cursor, kept on its row, makes it resume
 * where its last unit ended, whatever the invocation. Each call does at least one unit and
 * goes on while `now()` is before the budget's end: it answers `more`, with the identifier
 * of the job it worked on, while a job remains, and `done` when none does. A failed
 * reaction, or a statistics source not configured, is the answer, and its unit is rolled
 * back. No job asks the statistics source anything (SEN-36, STA-43).
 */
export async function processRecalculationJobs<E>(
  ctx: RecalculationContext,
  reactions: readonly RegroupingReactions<E>[],
): Promise<Result<RecalculationProgress, E | SourceNotConfigured>> {
  let heldJobId: number | null = null;
  for (;;) {
    const step: Result<Step, E | SourceNotConfigured> = await runUnit(ctx, reactions, heldJobId);
    if (!step.ok) {
      return step;
    }
    const value: Step = step.value;
    if (value.kind === 'done' || (value.kind === 'advanced' && value.isNoneLeft)) {
      return ok({ kind: 'done' });
    }
    const progress = { kind: 'more', cursor: String(value.jobId) } as const;
    if (value.kind === 'held' || now() >= ctx.budget.endsAt) {
      return ok(progress);
    }
    heldJobId = value.jobId;
  }
}

/**
 * Records a full recalculation job, of every case, profile and trend, in the caller's
 * transaction `tx` with its `cause` (SEN-34 item d, CL-SEN-16, CL-SEN-17, CL-SEN-18): a
 * parameter change, a type's change, a player-data deletion, a withdrawal, a restore's
 * re-application or the owner's request.
 */
export async function requestFullRecalculation(
  tx: Transaction,
  cause: RecalculationCause,
): Promise<void> {
  await requestRecalculation(tx, { kind: 'full' }, cause);
}

/**
 * The instant at which the recalculation task is due (module map, section 4; CL-SEN-16):
 * `at`, at once, while a job is pending or running, null when none is.
 */
export async function nextDueAt(db: Database, at: EpochMs): Promise<EpochMs | null> {
  const [job] = await db.select({ id: recalculationJobs.id }).from(recalculationJobs).limit(1);
  return job === undefined ? null : at;
}
