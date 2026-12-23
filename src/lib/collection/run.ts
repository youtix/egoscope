// One collection run in resumable chunks (module map §4 `news-collection`; COL-13, COL-15,
// COL-41, COL-44, TRV-30): each active source read once per pass, within the pass's budget,
// and the health of the failed sources applied once every source is read.
import 'server-only';

import { and, asc, eq, gt, lte, min, notExists, sql } from 'drizzle-orm';
import { z } from 'zod';

import { collectionSourceReads, pressSourceDeactivations, pressSources, taskRuns } from '@/lib/db';
import { getParams, valueAt } from '@/lib/params';
import { pressFeeds } from '@/lib/press-feeds';
import { now, toEpochMs } from '@/lib/time';

import { finishRun } from './health';
import { collectSource } from './read-record';
import { readsDurationMs } from './source-read';

import type { SourceOutcome } from './health';
import type { RunFinish, RunSource, SourceRun } from './read-record';
import type { Database, Transaction } from '@/lib/db';
import type { PressFeeds } from '@/lib/press-feeds';
import type { ChunkOutcome } from '@/lib/scheduler';
import type { EpochMs } from '@/lib/time';

// The maximum age is a number of days of 24 hours (COL-24).
const DAY_MS = 86_400_000;

const SUCCEEDED: ChunkOutcome = { kind: 'done', result: 'succeeded' };
const FAILED: ChunkOutcome = { kind: 'done', result: 'failed' };

// The cursor of a chunk that the budget stopped: the sources that its pass had read then.
const cursorSchema = z.strictObject({ readSourceIds: z.array(z.number().int().positive()) });

/**
 * One chunk of a run of `news-collection`, as its task handler passes it: the run's row
 * `runId` and its pass `passId`, the cursor that the last chunk gave, the end of the pass's
 * budget, and the signal of its calls.
 */
export type CollectionChunk = Readonly<{
  runId: number;
  passId: string;
  cursor: string | null;
  endsAt: EpochMs;
  signal: AbortSignal;
}>;

/**
 * The starts of the chunk's run: its own row's, from which it measures the time since each
 * source's R (CL-COL-04), and its pass's, the start of the pass's first run, at which the
 * pass takes the sources it reads (COL-15).
 */
type RunStarts = Readonly<{ startedAt: EpochMs; passStartedAt: EpochMs }>;

/** The starts of the run `runId` of the pass `passId`; a run that has not started throws. */
async function runStarts(db: Database, runId: number, passId: string): Promise<RunStarts> {
  const passStart = db
    .select({ at: min(taskRuns.startedAt) })
    .from(taskRuns)
    .where(eq(taskRuns.passId, passId));
  const [run] = await db
    .select({
      startedAt: taskRuns.startedAt,
      passStartedAt: sql<Date>`least(${taskRuns.startedAt}, (${passStart}))`.mapWith(
        taskRuns.startedAt,
      ),
    })
    .from(taskRuns)
    .where(eq(taskRuns.id, runId));
  if (run === undefined || run.startedAt === null) {
    throw new Error(`The collection run ${String(runId)} has not started.`);
  }
  return {
    startedAt: toEpochMs(run.startedAt.getTime()),
    passStartedAt: toEpochMs(run.passStartedAt.getTime()),
  };
}

/**
 * The reads of the pass `passId`, whichever of its runs made them, which a read writes in its
 * own transaction (COL-15): the outcome of each source it read, and the source of its latest
 * read, null before its first.
 */
type PassReads = Readonly<{ outcomes: Map<number, SourceOutcome>; latest: number | null }>;

/** The reads of the pass `passId`, in the order they were written. */
async function passReads(db: Database, passId: string): Promise<PassReads> {
  const reads = await db
    .select({
      pressSourceId: collectionSourceReads.pressSourceId,
      outcome: collectionSourceReads.outcome,
      readAt: collectionSourceReads.readAt,
    })
    .from(collectionSourceReads)
    .innerJoin(taskRuns, eq(taskRuns.id, collectionSourceReads.taskRunId))
    .where(eq(taskRuns.passId, passId))
    .orderBy(asc(collectionSourceReads.id));
  const outcomes = new Map(
    reads.map(({ pressSourceId, outcome, readAt }): [number, SourceOutcome] => [
      pressSourceId,
      outcome === 'success'
        ? { pressSourceId, outcome }
        : { pressSourceId, outcome, readAt: toEpochMs(readAt.getTime()) },
    ]),
  );
  return { outcomes, latest: reads.at(-1)?.pressSourceId ?? null };
}

/**
 * The sources that `cursor` lists, none for a run's first chunk. A cursor that no chunk of a
 * collection wrote is a bug of the handler that throws.
 */
const cursorSources = (cursor: string | null): ReadonlySet<number> =>
  new Set(cursor === null ? [] : cursorSchema.parse(JSON.parse(cursor)).readSourceIds);

/**
 * Whether a chunk of the pass already applied the health of its failures, which it does in
 * the transaction of the pass's last read: then that read is the pass's latest, and no
 * cursor lists it, since its chunk answered `done` right after it. A latest read that the
 * cursor lists was followed by a `more`, so the health waits; one that it does not list is
 * taken as that last read, also after a stop in the middle of a chunk whose unread sources
 * were all deactivated before the resumption, where the pass then counts no failure rather
 * than count one twice (COL-15, COL-41).
 */
const isHealthApplied = (reads: PassReads, listed: ReadonlySet<number>): boolean =>
  reads.latest !== null && !listed.has(reads.latest);

/**
 * The sources that the pass started at `passStartedAt` reads, in the order they were added:
 * those active now that were already active at its start, added (attested) by then and
 * reactivated since by no change; deactivated and withdrawn ones are not read (COL-09,
 * COL-10). A source that the owner adds or reactivates during a pass waits for the next
 * one: the set that the pass reads can then only shrink, so that no source appears unread
 * after the read that applied the pass's health, which would apply it twice (COL-15, COL-41).
 */
async function passSources(db: Database, passStartedAt: EpochMs): Promise<readonly RunSource[]> {
  const start = new Date(passStartedAt);
  const reactivatedSince = db
    .select({ id: pressSourceDeactivations.id })
    .from(pressSourceDeactivations)
    .where(
      and(
        eq(pressSourceDeactivations.pressSourceId, pressSources.id),
        gt(pressSourceDeactivations.reactivatedAt, start),
      ),
    );
  return db
    .select({
      id: pressSources.id,
      outletName: pressSources.outletName,
      feedUrl: pressSources.feedUrl,
      language: pressSources.language,
      outletTimeZone: pressSources.outletTimeZone,
    })
    .from(pressSources)
    .where(
      and(
        eq(pressSources.activationStatus, 'active'),
        lte(pressSources.publicSportsPressAttestedAt, start),
        notExists(reactivatedSince),
      ),
    )
    .orderBy(asc(pressSources.id));
}

/** The run of the chunk, with its start, the maximum age in force then and the parameters (CL-COL-04). */
async function sourceRun(
  db: Database,
  chunk: CollectionChunk,
  startedAt: EpochMs,
): Promise<SourceRun> {
  const maxAgeDays = await valueAt(db, 'collection.maxArticleAgeDays', startedAt);
  return {
    runId: chunk.runId,
    passId: chunk.passId,
    startedAt,
    maxAgeMs: maxAgeDays * DAY_MS,
    params: await getParams(db),
    endsAt: chunk.endsAt,
    signal: chunk.signal,
  };
}

/** Where the run resumes: the sources its pass has read so far, by identifier. */
const cursorOf = (outcomes: ReadonlyMap<number, SourceOutcome>): string =>
  JSON.stringify({ readSourceIds: [...outcomes.keys()] });

/** Applies the health of the pass `passId`'s failures, one outcome per source it read (COL-41, COL-44). */
const finishPass = async (
  tx: Transaction,
  passId: string,
  outcomes: Iterable<SourceOutcome>,
): Promise<void> => finishRun(tx, { outcomes: [...outcomes], passId });

/** The sources left to read in a chunk, with the outcomes of those that the pass read. */
type ChunkReads = Readonly<{
  run: SourceRun;
  unread: readonly RunSource[];
  outcomes: Map<number, SourceOutcome>;
  chunk: CollectionChunk;
}>;

/**
 * Reads the sources `unread` one after the other while the budget leaves room for the reads
 * of one more, the last of them applying the health of the pass with its read; answers `more`
 * with the sources that the pass has read as soon as it does not.
 */
async function readSources(
  db: Database,
  feeds: PressFeeds,
  { run, unread, outcomes, chunk }: ChunkReads,
): Promise<ChunkOutcome> {
  const duration = readsDurationMs(run.params.get('collection.readAttempts'));
  const last = unread.at(-1);
  for (const source of unread) {
    if (now() + duration > chunk.endsAt) {
      return { kind: 'more', cursor: cursorOf(outcomes) };
    }
    const finish: RunFinish | null =
      source === last
        ? async (tx, outcome) => finishPass(tx, run.passId, [...outcomes.values(), outcome])
        : null;
    outcomes.set(source.id, await collectSource(db, feeds, { source, run, finish }));
  }
  return SUCCEEDED;
}

/**
 * Runs one chunk of a collection run (module map §4 `news-collection`; COL-13, COL-15,
 * COL-41, COL-44, TRV-30): reads, one after the other, each active source that was already
 * active when the chunk's pass started and that no run of the pass has read, each with `collectSource`, as long as the budget leaves room for
 * its reads with their pauses (`collection.readAttempts` of them) before `chunk.endsAt`, and
 * answers `more` with a cursor that lists the sources the pass has read when it does not.
 * The sources that the pass read are those of its read rows, which each read commits with
 * itself, so a resumed run, a new row in the same pass, reads none of them again, even one
 * that a stop kept out of the last cursor. The pass's last read applies, in its own
 * transaction, the failures of the pass, one outcome per source (`health.finishRun`), so
 * that a stop after it counts no failure twice; a chunk that finds every active source read
 * applies them only when no chunk did (`isHealthApplied`). It then answers `succeeded`,
 * whatever the sources' outcomes: their incidents say what failed (COL-41, COL-44). When
 * this installation reads no press feed, it reads and writes nothing and answers `failed`.
 * It never answers `source_late`; a cursor that it did not write throws.
 */
export async function runCollection(db: Database, chunk: CollectionChunk): Promise<ChunkOutcome> {
  const listed = cursorSources(chunk.cursor);
  const access = pressFeeds();
  if (!access.ok) {
    return FAILED;
  }
  const starts = await runStarts(db, chunk.runId, chunk.passId);
  const run = await sourceRun(db, chunk, starts.startedAt);
  const reads = await passReads(db, chunk.passId);
  const sources = await passSources(db, starts.passStartedAt);
  const unread = sources.filter((source) => !reads.outcomes.has(source.id));
  if (unread.length > 0) {
    return readSources(db, access.feeds, { run, unread, outcomes: reads.outcomes, chunk });
  }
  if (!isHealthApplied(reads, listed)) {
    await db.transaction(async (tx) => finishPass(tx, chunk.passId, reads.outcomes.values()));
  }
  return SUCCEEDED;
}
