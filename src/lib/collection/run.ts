// One collection run in resumable chunks (module map §4 `news-collection`; COL-13, COL-15,
// COL-41, COL-44, TRV-30): each active source read once per pass, within the pass's budget,
// and the health of the failed sources applied once every source is read.
import 'server-only';

import { asc, eq } from 'drizzle-orm';

import { collectionSourceReads, pressSources, taskRuns } from '@/lib/db';
import { getParams, valueAt } from '@/lib/params';
import { pressFeeds } from '@/lib/press-feeds';
import { now, toEpochMs } from '@/lib/time';

import { finishRun } from './health';
import { collectSource } from './read-record';
import { readsDurationMs } from './source-read';

import type { SourceOutcome } from './health';
import type { RunSource, SourceRun } from './read-record';
import type { Database } from '@/lib/db';
import type { ChunkOutcome } from '@/lib/scheduler';
import type { EpochMs } from '@/lib/time';

// The maximum age is a number of days of 24 hours (COL-24).
const DAY_MS = 86_400_000;

const SUCCEEDED: ChunkOutcome = { kind: 'done', result: 'succeeded' };
const FAILED: ChunkOutcome = { kind: 'done', result: 'failed' };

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

/** The start of the run `runId`, from which it measures the time since each source's R (CL-COL-04). */
async function runStart(db: Database, runId: number): Promise<EpochMs> {
  const [run] = await db
    .select({ startedAt: taskRuns.startedAt })
    .from(taskRuns)
    .where(eq(taskRuns.id, runId));
  const startedAt = run?.startedAt ?? null;
  if (startedAt === null) {
    throw new Error(`The collection run ${String(runId)} has not started.`);
  }
  return toEpochMs(startedAt.getTime());
}

/**
 * The outcome of every source that a run of the pass `passId` read, whichever run of the
 * pass read it: its read rows, which a read writes in its own transaction (COL-15).
 */
async function passOutcomes(db: Database, passId: string): Promise<Map<number, SourceOutcome>> {
  const reads = await db
    .select({
      pressSourceId: collectionSourceReads.pressSourceId,
      outcome: collectionSourceReads.outcome,
      readAt: collectionSourceReads.readAt,
    })
    .from(collectionSourceReads)
    .innerJoin(taskRuns, eq(taskRuns.id, collectionSourceReads.taskRunId))
    .where(eq(taskRuns.passId, passId));
  return new Map(
    reads.map(({ pressSourceId, outcome, readAt }): [number, SourceOutcome] => [
      pressSourceId,
      outcome === 'success'
        ? { pressSourceId, outcome }
        : { pressSourceId, outcome, readAt: toEpochMs(readAt.getTime()) },
    ]),
  );
}

/** The active sources, in the order they were added: deactivated and withdrawn ones are not read (COL-09, COL-10). */
async function activeSources(db: Database): Promise<readonly RunSource[]> {
  return db
    .select({
      id: pressSources.id,
      outletName: pressSources.outletName,
      feedUrl: pressSources.feedUrl,
      language: pressSources.language,
      outletTimeZone: pressSources.outletTimeZone,
    })
    .from(pressSources)
    .where(eq(pressSources.activationStatus, 'active'))
    .orderBy(asc(pressSources.id));
}

/** The run of the chunk, with its start, the maximum age in force then and the parameters (CL-COL-04). */
async function sourceRun(db: Database, chunk: CollectionChunk): Promise<SourceRun> {
  const startedAt = await runStart(db, chunk.runId);
  const maxAgeDays = await valueAt(db, 'collection.maxArticleAgeDays', startedAt);
  return {
    runId: chunk.runId,
    passId: chunk.passId,
    startedAt,
    maxAgeMs: maxAgeDays * DAY_MS,
    params: await getParams(db),
    signal: chunk.signal,
  };
}

/** Where the run resumes: the sources its pass has read so far, by identifier. */
const cursorOf = (outcomes: ReadonlyMap<number, SourceOutcome>): string =>
  JSON.stringify({ readSourceIds: [...outcomes.keys()].toSorted((left, right) => left - right) });

/**
 * Runs one chunk of a collection run (module map §4 `news-collection`; COL-13, COL-15,
 * COL-41, COL-44, TRV-30): reads, one after the other, each active source that no run of the
 * chunk's pass has read, each with `collectSource`, as long as the budget leaves room for
 * its reads with their pauses before `chunk.endsAt`, and answers `more` when it does not.
 * The sources that the pass read are those of its read rows, which each read commits with
 * itself, so a resumed run, a new row in the same pass, reads none of them again, even one
 * that a crash kept out of the last cursor, and the cursor, which lists them, is not read
 * back. Once every active source is read, it applies the failures of the pass, one outcome
 * per source (`health.finishRun`), and answers `succeeded`, whatever the sources' outcomes:
 * their incidents say what failed (COL-41, COL-44). When this installation reads no press
 * feed, it reads and writes nothing and answers `failed`. It never answers `source_late`.
 */
export async function runCollection(db: Database, chunk: CollectionChunk): Promise<ChunkOutcome> {
  const access = pressFeeds();
  if (!access.ok) {
    return FAILED;
  }
  const run = await sourceRun(db, chunk);
  const outcomes = await passOutcomes(db, chunk.passId);
  const duration = readsDurationMs(run.params.get('collection.readAttempts'));
  const sources = await activeSources(db);
  const unread = sources.filter((source) => !outcomes.has(source.id));
  for (const source of unread) {
    if (now() + duration > chunk.endsAt) {
      return { kind: 'more', cursor: cursorOf(outcomes) };
    }
    outcomes.set(source.id, await collectSource(db, access.feeds, { source, run }));
  }
  await db.transaction(async (tx) =>
    finishRun(tx, { outcomes: [...outcomes.values()], passId: chunk.passId }),
  );
  return SUCCEEDED;
}
