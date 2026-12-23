// The probes of a statistics update's wait, added to the run they belong to by the counters
// flush (module map §1.6 step 5, §1.9; CL-TRV-23, CL-TRV-25).
import { and, eq, gte, isNull, lte, or, sql } from 'drizzle-orm';

import { taskRuns } from '@/lib/db';

import { epochOf } from './runs';

import type { Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';
import type { Counters } from '@/lib/wake-plan';

/** A run of the statistics update, as far as the assignment of a call to it goes. */
export type CountedRun = Readonly<{ id: number; startedAt: EpochMs; finishedAt: EpochMs | null }>;

/** The largest value of the `smallint` column `task_runs.probe_count`. */
const MAX_PROBE_COUNT = 32_767;

/** The run that started last at or before `instant`. */
function latestStarted(runs: readonly CountedRun[], instant: EpochMs): CountedRun | null {
  let latest: CountedRun | null = null;
  for (const run of runs) {
    if (run.startedAt <= instant && (latest === null || run.startedAt > latest.startedAt)) {
      latest = run;
    }
  }
  return latest;
}

/** A stored run as `callsByRun` takes it, or none for a run that never started. */
function countedRun({
  id,
  startedAt,
  finishedAt,
}: Readonly<{ id: number; startedAt: Date | null; finishedAt: Date | null }>): CountedRun[] {
  if (startedAt === null) {
    return [];
  }
  return [
    {
      id,
      startedAt: epochOf(startedAt),
      finishedAt: finishedAt === null ? null : epochOf(finishedAt),
    },
  ];
}

/**
 * The number of calls that each run gets, by run identifier, of the calls made at `instants`
 * (CL-TRV-23, CL-TRV-25, TRV-26, record 0025). A call at `t` belongs to the run that started
 * last at or before `t`, when that run has not ended or ended at or after `t`: both ends are
 * inclusive, so a call at the instant that one run ended and the next started goes to the
 * next one. A call that no run holds is left out. Pure: it reads and writes nothing.
 */
export function callsByRun(
  runs: readonly CountedRun[],
  instants: readonly EpochMs[],
): ReadonlyMap<number, number> {
  const counts = new Map<number, number>();
  for (const instant of instants) {
    const latest = latestStarted(runs, instant);
    if (latest !== null && (latest.finishedAt === null || latest.finishedAt >= instant)) {
      counts.set(latest.id, (counts.get(latest.id) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * Adds the `statsSource` calls that a drain gave to the scheduled runs of the statistics
 * update that they belong to, in the caller's transaction `tx`, the one that records their
 * quota usage (CL-TRV-23, CL-TRV-25, TRV-26, record 0025). The run of a call is told by the
 * call's instant, never by the run that is running when the flush drains it, since an
 * instance writes its counters at most once a minute and keeps what it could not write until
 * a later request, so a call can be drained after its run ended, and one drain can hold two
 * days (see `callsByRun`). A run counts each call once, in a relative `UPDATE`, and
 * stays at 32,767, the largest `smallint`, with no error; a run that never probed keeps
 * `null`. Calls of other services, of a manual run, of another task and of no run add
 * nothing, and with no `statsSource` call it sends no statement. A limit of the counters: a
 * drain that races another instance's write can give back calls it already took, and
 * since probes are never rows, neither the quota nor this count can tell them from new
 * ones at the same instant, so both count them again.
 */
export async function countProbeCalls(
  tx: Transaction,
  probeCalls: Counters['probeCalls'],
): Promise<void> {
  const instants = probeCalls
    .filter(({ service }) => service === 'statsSource')
    .map(({ at }) => at);
  if (instants.length === 0) {
    return;
  }
  const first = Math.min(...instants);
  const last = Math.max(...instants);
  const earliest = new Date(first);
  const latest = new Date(last);
  // Both bounds only save rows: `callsByRun` judges each call against its run's own window.
  const notEndedBefore = or(isNull(taskRuns.finishedAt), gte(taskRuns.finishedAt, earliest));
  const candidates = await tx
    .select({ id: taskRuns.id, startedAt: taskRuns.startedAt, finishedAt: taskRuns.finishedAt })
    .from(taskRuns)
    .where(
      and(
        eq(taskRuns.taskKey, 'statistics-update'),
        eq(taskRuns.trigger, 'scheduled'),
        lte(taskRuns.startedAt, latest),
        notEndedBefore,
      ),
    );
  const runs = candidates.flatMap((run) => countedRun(run));
  for (const [id, calls] of callsByRun(runs, instants)) {
    // The integer literal makes the sum an integer: `coalesce` of the `smallint` column and an
    // integer is an integer, so a sum past 32,767 reaches `least` instead of failing.
    await tx
      .update(taskRuns)
      .set({
        probeCount: sql`least(coalesce(${taskRuns.probeCount}, 0) + ${calls}, ${MAX_PROBE_COUNT})`,
      })
      .where(eq(taskRuns.id, id));
  }
}
