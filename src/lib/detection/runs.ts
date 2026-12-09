// The detection journal (DET-55, CL-DET-25): one entry per run of `detection` or
// `classification-resume` with its counters, added up across the chunks of a run that
// resumes, listed newest first and purged with the other journals of the runs.
import 'server-only';

import { and, desc, eq, gte, inArray, isNotNull, lt, sql } from 'drizzle-orm';

import { detectionRuns, taskRuns } from '@/lib/db';
import { toEpochMs } from '@/lib/time';

import type { DetectionRunRow } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';
import type { PgColumn } from 'drizzle-orm/pg-core';

type Executor = Database | Transaction;
type TaskKey = (typeof taskRuns.$inferSelect)['taskKey'];

const MS_PER_DAY = 86_400_000;

/**
 * The counters of a detection-journal entry, each in the unit that CL-DET-25 gives: per
 * article, per fact, and in calls for the quota (DET-55).
 */
export type DetectionCounters = Omit<DetectionRunRow, 'id' | 'taskRunId'>;

/** What a chunk of a run adds to the counters of its entry: the counters that it leaves out stay as they are. */
export type DetectionCounterDelta = Partial<DetectionCounters>;

const added = (column: PgColumn) => sql`${column} + excluded.${sql.identifier(column.name)}`;
// A flow adds up across the chunks of a run.
const COUNTER_SUMS = {
  articlesReceived: added(detectionRuns.articlesReceived),
  articlesNotPrefilteredIn: added(detectionRuns.articlesNotPrefilteredIn),
  articlesClassified: added(detectionRuns.articlesClassified),
  articlesClassifiedWithoutFact: added(detectionRuns.articlesClassifiedWithoutFact),
  articlesFailed: added(detectionRuns.articlesFailed),
  factsAttachedToExistingEvent: added(detectionRuns.factsAttachedToExistingEvent),
  factsBelowThreshold: added(detectionRuns.factsBelowThreshold),
  factsBelowCoverageThreshold: added(detectionRuns.factsBelowCoverageThreshold),
  factsOld: added(detectionRuns.factsOld),
  factsAlreadyReportedByBacktest: added(detectionRuns.factsAlreadyReportedByBacktest),
  proposalsSubmitted: added(detectionRuns.proposalsSubmitted),
  occurrencesAdded: added(detectionRuns.occurrencesAdded),
  descriptionsReplaced: added(detectionRuns.descriptionsReplaced),
  eventsCreated: added(detectionRuns.eventsCreated),
  quotaCallsUsed: added(detectionRuns.quotaCallsUsed),
  // A state at the end of the run: the last chunk's value, kept when a chunk gives none.
  quotaCallsLeft: sql`coalesce(excluded.quota_calls_left, ${detectionRuns.quotaCallsLeft})`,
};

// The root of the chain of runs of one task that `taskRunId` continues through `parent_run_id`, or
// the run itself when it has no such parent: the run whose entry the whole chain adds to
// (CL-DET-25). The chain climbs only through parents of the same task: a detection run that is
// chained after a collection run (TRV-26) has an entry of its own (DET-55). A parent that the
// purge deleted leaves its child as the root. UNION stops a chain that loops.
// The `coalesce(…, taskRunId)` fallback is reached only by a chain that loops, which no write of
// the scheduler makes.
const SAME_TASK_PARENT = sql`(
  select parent.id from task_runs as parent
    where parent.id = run.parent_run_id and parent.task_key = run.task_key
)`;
const rootOfChain = (taskRunId: number) => sql<number>`coalesce((
  with recursive chain(id, up) as (
    select run.id, ${SAME_TASK_PARENT} from task_runs as run where run.id = ${taskRunId}
    union
    select run.id, ${SAME_TASK_PARENT}
      from task_runs as run
      join chain on run.id = chain.up
  )
  select id from chain where up is null
), ${taskRunId})`;

/**
 * Adds a chunk's counters to the entry of the run `taskRunId`, which the first chunk
 * creates. A resumption after an interruption is a new task run of the same task chained to
 * the run it continues by `parent_run_id`: its chunks add to the entry of the first run of the chain,
 * so the entry counts the whole run (DET-55, CL-DET-25). The articles still waiting and the
 * calls left are states at the end of the run: a chunk that gives one replaces it.
 */
export async function addRunCounters(
  db: Executor,
  taskRunId: number,
  delta: DetectionCounterDelta,
): Promise<void> {
  await db
    .insert(detectionRuns)
    .values({ ...delta, taskRunId: rootOfChain(taskRunId) })
    .onConflictDoUpdate({
      target: detectionRuns.taskRunId,
      set: {
        ...COUNTER_SUMS,
        ...(delta.articlesStillQueued !== undefined && {
          articlesStillQueued: sql`excluded.articles_still_queued`,
        }),
      },
    });
}

/** A period of the indicators: from `from`, included, to `to`, excluded (CL-DET-24). */
export type DetectionPeriod = Readonly<{ from: EpochMs; to: EpochMs }>;

/** An entry of the detection journal: the run, when it started, and its counters (DET-55). */
export type DetectionJournalEntry = Readonly<{
  id: number;
  taskRunId: number;
  taskKey: TaskKey;
  startedAt: EpochMs;
  counters: DetectionCounters;
}>;

/** Which entries the journal lists: those of runs started in `period`, every entry when it is left out. */
export type DetectionJournalFilter = Readonly<{ period?: DetectionPeriod }>;

// A run that has an entry has started: the instant is never null once the others are left out.
const startedAt = sql<Date>`${taskRuns.startedAt}`.mapWith(taskRuns.dueAt);

const startedFrom = (instant: EpochMs) => gte(taskRuns.startedAt, new Date(instant));
const startedBefore = (instant: EpochMs) => lt(taskRuns.startedAt, new Date(instant));

/** The entries of the detection journal, the latest run first (DET-55, CA-DET-33). */
export async function runs(
  db: Executor,
  filter: DetectionJournalFilter = {},
): Promise<readonly DetectionJournalEntry[]> {
  const { period } = filter;
  const rows = await db
    .select({ run: taskRuns, entry: detectionRuns, startedAt })
    .from(detectionRuns)
    .innerJoin(taskRuns, eq(taskRuns.id, detectionRuns.taskRunId))
    .where(
      and(
        isNotNull(taskRuns.startedAt),
        period && startedFrom(period.from),
        period && startedBefore(period.to),
      ),
    )
    .orderBy(desc(taskRuns.startedAt), desc(detectionRuns.id));
  return rows.map(({ run, entry, startedAt: start }) => {
    const { id, taskRunId, ...counters } = entry;
    return { id, taskRunId, taskKey: run.taskKey, startedAt: toEpochMs(start.getTime()), counters };
  });
}

/**
 * Deletes, in the purge's transaction `tx`, the entries of the runs started more than
 * `journal.retentionDays` before `now`, whose age is that of their run (DET-55, TRV-48).
 * Returns the number of entries deleted, which the purge journals.
 */
export async function purgeExpiredRuns(
  tx: Transaction,
  retention: Readonly<{ now: EpochMs; retentionDays: number }>,
): Promise<number> {
  const cutoff = new Date(retention.now - retention.retentionDays * MS_PER_DAY);
  const expired = tx
    .select({ id: taskRuns.id })
    .from(taskRuns)
    .where(lt(taskRuns.startedAt, cutoff));
  const deleted = await tx
    .delete(detectionRuns)
    .where(inArray(detectionRuns.taskRunId, expired))
    .returning({ id: detectionRuns.id });
  return deleted.length;
}
