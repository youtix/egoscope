// The runs of the Lot 2 world of collection and detection (module map, testing): two
// collection runs of two press sources of their own, one read and one unreachable. Every
// outlet and title is invented (ADR 0006).
import { eq } from 'drizzle-orm';

import { collectionSourceReads } from '@/lib/db';

import { insertCollectionRun, insertSourceRead } from '../factories/collection';
import {
  ago,
  article,
  DAY_MS,
  HOUR_MS,
  MONTH_MS,
  sourceWritten,
  WEEK_MS,
  workingColumns,
} from './collection-detection-lot2-collection';

import type { Outlet, SourceRow } from './collection-detection-lot2-collection';
import type { Database } from '@/lib/db';

type ReadColumns = Partial<typeof collectionSourceReads.$inferInsert>;

// The attempts of a read that fails (COL-13), and the failed runs that put a source down:
// the default of COL-41.
const READ_ATTEMPTS = 3;
const RUNS_BEFORE_DOWN = 2;
const RUN_SOURCES = {
  read: { outlet: 'Tidewater Tribune Sports', name: 'tidewater-tribune' },
  failing: { outlet: 'Granite Ridge Gazette', name: 'granite-ridge' },
} as const satisfies Readonly<Record<string, Outlet>>;
// The articles that the earlier run recorded, and the one that the later run's catch-up did.
const EARLIER_TITLES = [
  'Harbor City edges the Lakeshore team in overtime',
  'Guard from Harbor City returns after a short rest',
];
const CATCH_UP_TITLE = 'Coach praises the bench of Harbor City';
const FAILED_READ = { outcome: 'failure', failureReason: 'unreachable' } as const;

/** A run of `news-collection` that ended `ms` before the clock. */
async function runEndedAgo(db: Database, ms: number) {
  const at = ago(ms);
  return insertCollectionRun(db, { overrides: { dueAt: at, startedAt: at, finishedAt: at } });
}

/** The two sources that the runs read, written first when none is there. */
async function runSources(
  db: Database,
): Promise<Readonly<{ read: SourceRow; failing: SourceRow }>> {
  const readColumns = workingColumns(ago(DAY_MS), ago(HOUR_MS));
  const read = await sourceWritten(db, RUN_SOURCES.read, readColumns);
  // Read a month ago, then unreachable in both runs, the second one putting it down (COL-41).
  const failing = await sourceWritten(db, RUN_SOURCES.failing, {
    healthStatus: 'down',
    firstSuccessfulReadAt: ago(MONTH_MS),
    lastSuccessfulReadAt: ago(WEEK_MS),
    consecutiveFailedRuns: RUNS_BEFORE_DOWN,
    failureStreakStartedAt: ago(DAY_MS),
    healthStatusChangedAt: ago(HOUR_MS),
  });
  return { read: read.source, failing: failing.source };
}

/** What a read of a run is: the run, the source, and the columns that tell how it went. */
type ReadOf = Readonly<{ taskRunId: number; source: SourceRow; overrides: ReadColumns }>;

/** The read of the source in the run, one new item unless `overrides` says otherwise. */
async function readOf(db: Database, { taskRunId, source, overrides }: ReadOf): Promise<void> {
  await insertSourceRead(db, {
    taskRunId,
    pressSourceId: source.id,
    overrides: { feedUrlRead: source.feedUrl, itemsRead: 1, newArticles: 1, ...overrides },
  });
}

/** The failed read of the source in the run, made `ms` before the clock after every attempt. */
async function failedReadOf(
  db: Database,
  run: Readonly<{ taskRunId: number; source: SourceRow }>,
  ms: number,
): Promise<void> {
  const none = { itemsRead: 0, newArticles: 0 };
  const overrides = { readAt: ago(ms), readAttempts: READ_ATTEMPTS, ...none, ...FAILED_READ };
  await readOf(db, { ...run, overrides });
}

/** The ids of the two runs and the two sources that the reads tell of. */
type RunsAndSources = Readonly<{
  earlier: number;
  later: number;
  read: SourceRow;
  failing: SourceRow;
}>;

/** The instants of an article published and collected `ms` before the clock. */
const collectedAt = (ms: number) => ({
  retainedPublishedAt: ago(ms),
  firstCollectedAt: ago(ms),
});

/** The three articles that the runs recorded, each at the end of the run that recorded it. */
async function writeRunArticles(db: Database, ids: RunsAndSources): Promise<void> {
  const { earlier, later, read } = ids;
  for (const title of EARLIER_TITLES) {
    const recorded = { firstTaskRunId: earlier, ...collectedAt(DAY_MS) };
    await article(db, { source: read, title }, recorded);
  }
  const catchUp = { firstTaskRunId: later, ...collectedAt(HOUR_MS) };
  await article(db, { source: read, title: CATCH_UP_TITLE }, catchUp);
}

/** The four reads of the two runs: each source read in each run, the second one failing. */
async function writeRunReads(db: Database, ids: RunsAndSources): Promise<void> {
  const { earlier, later, read, failing } = ids;
  const first = { itemsRead: EARLIER_TITLES.length, newArticles: EARLIER_TITLES.length };
  const firstRead = { readAt: ago(DAY_MS), ...first };
  await readOf(db, { taskRunId: earlier, source: read, overrides: firstRead });
  await failedReadOf(db, { taskRunId: earlier, source: failing }, DAY_MS);
  const catchUp = {
    readAt: ago(HOUR_MS),
    catchUpReferenceAt: ago(DAY_MS),
    uncollectedPeriodStartAt: ago(DAY_MS),
    uncollectedPeriodEndAt: ago(HOUR_MS),
  };
  await readOf(db, { taskRunId: later, source: read, overrides: catchUp });
  await failedReadOf(db, { taskRunId: later, source: failing }, HOUR_MS);
}

/**
 * Two collection runs of two press sources (COL-13, COL-45, COL-48, CL-COL-07): the
 * earlier one, a day ago, read the first source and recorded two articles, and found the
 * second one unreachable after three attempts; the later one, an hour ago, read the first
 * as a catch-up of the period that no run had read since, recording one more article, and
 * found the second one unreachable again, which put it down. The dates of each source
 * agree with its reads. Once applied, it is left as it is, and gives null.
 */
export async function collectionRunsWithAFailedSource(db: Database): Promise<number | null> {
  const { read, failing } = await runSources(db);
  const heldReads = eq(collectionSourceReads.pressSourceId, failing.id);
  if ((await db.$count(collectionSourceReads, heldReads)) > 0) {
    return null;
  }
  const earlier = await runEndedAgo(db, DAY_MS);
  const later = await runEndedAgo(db, HOUR_MS);
  const ids = { earlier: earlier.id, later: later.id, read, failing };
  await writeRunReads(db, ids);
  await writeRunArticles(db, ids);
  return later.id;
}
