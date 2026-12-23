// The runner of the recalculation jobs (CL-SEN-16; sensitivity-and-profiles.md sections 1.4
// and 2.1; module map, section 4, task `recalculation`): one job at a time in the order
// recorded, player by player, then trend by trend, each unit in a transaction of its own
// with the job's cursor, so that a job spans invocations and resumes where its last unit
// ended (the units themselves are in job-units.ts); and the operations around it: a full
// job's request and the instant the task is due.
import 'server-only';

import { asc, desc, eq, is, sql, TransactionRollbackError } from 'drizzle-orm';

import { parameterSnapshots, recalculationJobs } from '@/lib/db';
import { snapshotCalculationParams } from '@/lib/params';
import { ok } from '@/lib/result';
import { now } from '@/lib/time';

import { snapshotParams } from './engine-params';
import { readCursor, startCursor } from './job-scopes';
import { nextUnit } from './job-units';
import { requestRecalculation } from './recalculate';

import type { SourceNotConfigured, Unit } from './job-units';
import type { RecalculationCause } from './recalculate';
import type { RecalculationJobRow, RegroupingReactions } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { Err, Result } from '@/lib/result';
import type { EngineParams } from '@/lib/stats-engine';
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

/** What a unit left: the job it worked on, while one remains; none when no job is left. */
type Step = Readonly<{ jobId: number }> | null;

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
 * next unit, from the cursor that the job's row holds, whichever invocation wrote it
 * (TRV-30). A failure rolls the unit back whole, so that the next call does it again.
 */
async function runUnit<E>(
  ctx: RecalculationContext,
  reactions: readonly RegroupingReactions<E>[],
): Promise<Result<Step, E | SourceNotConfigured>> {
  let failure: Err<E | SourceNotConfigured> | undefined;
  try {
    return await ctx.db.transaction(async (tx) => {
      const locked = await lockedJob(tx);
      if (locked === undefined) {
        return ok(null);
      }
      const done = await nextUnit(await unitOf(tx, locked, now()), reactions);
      if (!done.ok) {
        failure = done;
        tx.rollback();
        return done;
      }
      return ok(done.value ? null : { jobId: locked.id });
    });
  } catch (error) {
    // The driver signals the rollback asked above with this error, and the failure is the answer.
    // The error can come from another copy of drizzle-orm, so `is` knows it by its kind.
    if (failure !== undefined && is(error, TransactionRollbackError)) {
      return failure;
    }
    throw error;
  }
}

/**
 * Runs the recalculation jobs (CL-SEN-16, SEN-34, SEN-36, TRV-30; sensitivity-and-profiles.md
 * sections 1.4 and 2.1), one at a time: the running job, else the oldest pending one,
 * started with the snapshot of the calculation parameters in force. A job goes unit by
 * unit, each in a transaction of its own at its own instant: each player it covers, in
 * ascending identifier, his cases written with the `reactions` (module map, section 1.10)
 * and his profiles of every type; then the trend of each of its types; and its end, in the
 * unit of its last trend, which deletes it and journals `profiles_recalculated` with its
 * cause and the number of profiles it wrote or erased, naming no player and no type
 * (TRV-41, DSN-29). A full job covers every followed player and every type; a job of
 * players, those players, then the trends of the types it names and of their profiles,
 * cases and events when it starts. Its cursor, kept on its row, makes it resume where its
 * last committed unit ended, at the next call, whichever invocation left it: passes never
 * overlap, and the lock of each unit on the job's row orders any two calls. Each call does
 * at least one unit and goes on while `now()` is before the budget's end: it answers
 * `more`, with the identifier of the job it worked on, while a job remains, and `done`
 * when none does. A failed reaction, or a statistics source not configured, is the answer,
 * and its unit is rolled back. No job asks the statistics source anything (SEN-36, STA-43).
 */
export async function processRecalculationJobs<E>(
  ctx: RecalculationContext,
  reactions: readonly RegroupingReactions<E>[],
): Promise<Result<RecalculationProgress, E | SourceNotConfigured>> {
  for (;;) {
    const step: Result<Step, E | SourceNotConfigured> = await runUnit(ctx, reactions);
    if (!step.ok) {
      return step;
    }
    if (step.value === null) {
      return ok({ kind: 'done' });
    }
    if (now() >= ctx.budget.endsAt) {
      return ok({ kind: 'more', cursor: String(step.value.jobId) });
    }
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
