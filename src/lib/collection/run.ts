// One collection run in resumable chunks (module map §4 `news-collection`; COL-13, COL-15,
// COL-41, COL-44, TRV-30): each active source read once per run, its resumptions included,
// within the pass's budget, and the health of the failed sources applied once every source is
// read.
import 'server-only';

import { and, asc, eq, gt, inArray, lte, min, notExists, sql } from 'drizzle-orm';
import { z } from 'zod';

import { collectionSourceReads, pressSourceDeactivations, pressSources, taskRuns } from '@/lib/db';
import { getParams, valueAt } from '@/lib/params';
import { pressFeeds } from '@/lib/press-feeds';
import { now, toEpochMs } from '@/lib/time';

import { finishRun } from './health';
import { collectSource } from './read-record';
import { runChain } from './run-chain';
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

// The cursor of a chunk that the budget stopped: the sources that its run had read then.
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
 * source's R (CL-COL-04), and its first row's, the start of the run that its row resumes, if
 * any (`runChain`), at which the run takes the sources it reads (COL-15).
 */
type RunStarts = Readonly<{ startedAt: EpochMs; firstStartedAt: EpochMs }>;

/** The starts of the run whose row is `runId`; a run that has not started throws. */
async function runStarts(db: Database, runId: number): Promise<RunStarts> {
  const firstStart = db
    .select({ at: min(taskRuns.startedAt) })
    .from(taskRuns)
    .where(inArray(taskRuns.id, runChain(runId)));
  const [run] = await db
    .select({
      startedAt: taskRuns.startedAt,
      firstStartedAt: sql<Date>`least(${taskRuns.startedAt}, (${firstStart}))`.mapWith(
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
    firstStartedAt: toEpochMs(run.firstStartedAt.getTime()),
  };
}

/**
 * The reads of the run whose row is `runId`, whichever of its rows made them, which a read
 * writes in its own transaction (COL-15): the outcome of each source it read, and the source
 * of its latest read, null before its first. Another run of the same pass, an on-demand run
 * after a scheduled one say, reads every source again (COL-13, CL-COL-20).
 */
type RunReads = Readonly<{ outcomes: Map<number, SourceOutcome>; latest: number | null }>;

/** The reads of the run whose row is `runId`, in the order they were written. */
async function runReads(db: Database, runId: number): Promise<RunReads> {
  const reads = await db
    .select({
      pressSourceId: collectionSourceReads.pressSourceId,
      outcome: collectionSourceReads.outcome,
      readAt: collectionSourceReads.readAt,
    })
    .from(collectionSourceReads)
    .where(inArray(collectionSourceReads.taskRunId, runChain(runId)))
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
 * Whether a chunk of the run already applied the health of its failures, which it does in
 * the transaction of the run's last read: then that read is the run's latest, and no
 * cursor lists it, since its chunk answered `done` right after it. A latest read that the
 * cursor lists was followed by a `more`, so the health waits; one that it does not list is
 * taken as that last read, also after a stop in the middle of a chunk whose unread sources
 * were all deactivated before the resumption, where the run then counts no failure rather
 * than count one twice (COL-15, COL-41).
 */
const isHealthApplied = (reads: RunReads, listed: ReadonlySet<number>): boolean =>
  reads.latest !== null && !listed.has(reads.latest);

/**
 * The sources that the run started at `firstStartedAt` reads, in the order they were added:
 * those active now that were already active at its start, added (attested) by then and
 * reactivated since by no change; deactivated and withdrawn ones are not read (COL-09,
 * COL-10). A source that the owner adds or reactivates during a run waits for the next
 * one: the set that the run reads can then only shrink, so that no source appears unread
 * after the read that applied the run's health, which would apply it twice (COL-15, COL-41).
 */
async function runSources(db: Database, firstStartedAt: EpochMs): Promise<readonly RunSource[]> {
  const start = new Date(firstStartedAt);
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

/** Where the run resumes: the sources it has read so far, by identifier. */
const cursorOf = (outcomes: ReadonlyMap<number, SourceOutcome>): string =>
  JSON.stringify({ readSourceIds: [...outcomes.keys()] });

/**
 * Applies the health of a run's failures, one outcome per source it read, its facts emitted
 * under the pass `passId` (COL-41, COL-44).
 */
const applyHealth = async (
  tx: Transaction,
  passId: string,
  outcomes: Iterable<SourceOutcome>,
): Promise<void> => finishRun(tx, { outcomes: [...outcomes], passId });

/** The sources left to read in a chunk, with the outcomes of those that the run read. */
type ChunkReads = Readonly<{
  run: SourceRun;
  unread: readonly RunSource[];
  outcomes: Map<number, SourceOutcome>;
  chunk: CollectionChunk;
}>;

/**
 * Reads the sources `unread` one after the other while the budget leaves room for the reads
 * of one more, the last of them applying the health of the run with its read; answers `more`
 * with the sources that the run has read as soon as it does not.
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
        ? async (tx, outcome) => applyHealth(tx, run.passId, [...outcomes.values(), outcome])
        : null;
    outcomes.set(source.id, await collectSource(db, feeds, { source, run, finish }));
  }
  return SUCCEEDED;
}

/**
 * Runs one chunk of a collection run (module map §4 `news-collection`; COL-13, COL-15,
 * COL-41, COL-44, TRV-30): reads, one after the other, each active source that was already
 * active when the run started and that the run has not read, each with `collectSource`, as
 * long as the budget leaves room for its reads with their pauses (`collection.readAttempts`
 * of them) before `chunk.endsAt`, and answers `more` with a cursor that lists the sources
 * the run has read when it does not. The run is the chunk's row and the interrupted rows that
 * it resumes (`runChain`), and the sources it read are those of their read rows, which each
 * read commits with itself, so a resumption, a new row in the same pass, reads none of them
 * again, even one that a stop kept out of the last cursor; another run of the same pass, an
 * on-demand run that waited for a scheduled one say, reads every source again (CL-COL-20).
 * The run's last read applies, in its own transaction, the failures of the run, one outcome
 * per source (`health.finishRun`), so that a stop after it counts no failure twice; a chunk
 * that finds every active source read applies them only when no chunk did
 * (`isHealthApplied`). It then answers `succeeded`, whatever the sources' outcomes: their
 * incidents say what failed (COL-41, COL-44). When this installation reads no press feed, it
 * reads and writes nothing and answers `failed`. It never answers `source_late`; a cursor
 * that it did not write throws.
 */
export async function runCollection(db: Database, chunk: CollectionChunk): Promise<ChunkOutcome> {
  const listed = cursorSources(chunk.cursor);
  const access = pressFeeds();
  if (!access.ok) {
    return FAILED;
  }
  const starts = await runStarts(db, chunk.runId);
  const run = await sourceRun(db, chunk, starts.startedAt);
  const reads = await runReads(db, chunk.runId);
  const sources = await runSources(db, starts.firstStartedAt);
  const unread = sources.filter((source) => !reads.outcomes.has(source.id));
  if (unread.length > 0) {
    return readSources(db, access.feeds, { run, unread, outcomes: reads.outcomes, chunk });
  }
  if (!isHealthApplied(reads, listed)) {
    await db.transaction(async (tx) => applyHealth(tx, chunk.passId, reads.outcomes.values()));
  }
  return SUCCEEDED;
}
