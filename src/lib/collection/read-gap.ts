// The gap test of a successful read (COL-46, CL-COL-13, CL-COL-24): a possible collection gap
// from the source's reference instant R to its feed's oldest item, and whether that gap
// shows a feed too short for the interval between two collections.
import 'server-only';

import { and, desc, eq, gt, lt, min, sql } from 'drizzle-orm';

import { collectionGaps, collectionSourceReads, journalEntries, taskRuns } from '@/lib/db';

import { oldestItemInstant } from './dating';

import type { GapTest } from './health';
import type { Transaction } from '@/lib/db';
import type { FeedItem } from '@/lib/press-feeds';
import type { EpochMs } from '@/lib/time';

/** The read whose gap is tested: its source, its feed's items, its reference instant R, its run and instant. */
export type GapRead = Readonly<{
  pressSourceId: number;
  items: readonly FeedItem[];
  outletZone: string | null;
  /** R of CL-COL-04, null for a source that no read has yet read successfully. */
  referenceAt: EpochMs | null;
  taskRunId: number;
  readAt: EpochMs;
}>;

/**
 * Runs the gap test of COL-46 on a successful read, in the caller's transaction `tx`
 * (CL-COL-13): the oldest item is the feed's dated item, recorded or not, with the earliest
 * cautious instant before the first-collection cap, and a gap from R to that instant is
 * recorded, with the source, the run and the instant of the read, when that instant is after
 * R; a gap is never deleted (H-01). A source's first successful read, which has no R
 * (CL-COL-04), and a feed without a dated item get no test.
 */
export async function testGap(tx: Transaction, read: GapRead): Promise<GapTest> {
  const oldest = oldestItemInstant(read.items, read.outletZone);
  if (oldest === null || read.referenceAt === null) {
    return 'not_run';
  }
  if (oldest <= read.referenceAt) {
    return 'no_gap';
  }
  await tx.insert(collectionGaps).values({
    pressSourceId: read.pressSourceId,
    gapStartAt: new Date(read.referenceAt),
    gapEndAt: new Date(oldest),
    detectedAt: new Date(read.readAt),
    taskRunId: read.taskRunId,
  });
  return 'gap_recorded';
}

/** When the pass `passId` started: its first run's start, a collection's; a pass without one is a bug. */
async function passStart(tx: Transaction, passId: string): Promise<Date> {
  const [pass] = await tx
    .select({ startedAt: min(taskRuns.startedAt) })
    .from(taskRuns)
    .where(eq(taskRuns.passId, passId));
  const startedAt = pass?.startedAt ?? null;
  if (startedAt === null) {
    throw new Error(`No collection run started in the pass ${passId}.`);
  }
  return startedAt;
}

/** The last pass of `news-collection` that started before `before`, with its start. */
async function previousPass(tx: Transaction, before: Date) {
  // The runs of a pass that started; one that has not started has no pass.
  const startedAt = sql<Date>`min(${taskRuns.startedAt})`.mapWith(taskRuns.startedAt);
  const [pass] = await tx
    .select({ passId: taskRuns.passId, startedAt })
    .from(taskRuns)
    .where(eq(taskRuns.taskKey, 'news-collection'))
    .groupBy(taskRuns.passId)
    .having(lt(startedAt, before))
    .orderBy(desc(startedAt))
    .limit(1);
  return pass;
}

/** The pass of the run that last read the source `pressSourceId` successfully, if any did. */
async function lastSuccessPass(tx: Transaction, pressSourceId: number) {
  const [read] = await tx
    .select({ passId: taskRuns.passId })
    .from(collectionSourceReads)
    .innerJoin(taskRuns, eq(taskRuns.id, collectionSourceReads.taskRunId))
    .where(
      and(
        eq(collectionSourceReads.pressSourceId, pressSourceId),
        eq(collectionSourceReads.outcome, 'success'),
      ),
    )
    .orderBy(desc(collectionSourceReads.readAt))
    .limit(1);
  return read?.passId;
}

/** Whether an occurrence of `news-collection` due strictly between `from` and `to` was missed (TRV-31). */
async function hasMissedBetween(tx: Transaction, from: Date, to: Date): Promise<boolean> {
  const dueAt = sql`(${journalEntries.messageParams}->>'dueAt')::double precision`;
  const [fromMs, toMs] = [from.getTime(), to.getTime()];
  const [missed] = await tx
    .select({ id: journalEntries.id })
    .from(journalEntries)
    .where(
      and(
        eq(journalEntries.messageKey, 'task_run_missed'),
        sql`${journalEntries.messageParams}->>'task' = 'news-collection'`,
        gt(dueAt, fromMs),
        lt(dueAt, toMs),
      ),
    )
    .limit(1);
  return missed !== undefined;
}

/**
 * Whether a gap that the pass `passId` recorded for the source `pressSourceId` shows a feed
 * too short for the interval between two collections, which raises "Add a collection time"
 * (COL-46, CL-COL-13, CA-COL-21): the source's previous successful read belongs to the
 * previous pass of `news-collection`, the runs of one pass counting as one run, and no
 * occurrence of `news-collection` due between the start of that pass and the start of this
 * one was missed. Read in the caller's transaction `tx`, before this read's row is written.
 */
export async function isFeedTooShort(
  tx: Transaction,
  { pressSourceId, passId }: Readonly<{ pressSourceId: number; passId: string }>,
): Promise<boolean> {
  const startedAt = await passStart(tx, passId);
  const previous = await previousPass(tx, startedAt);
  return (
    previous !== undefined &&
    (await lastSuccessPass(tx, pressSourceId)) === previous.passId &&
    !(await hasMissedBetween(tx, previous.startedAt, startedAt))
  );
}
