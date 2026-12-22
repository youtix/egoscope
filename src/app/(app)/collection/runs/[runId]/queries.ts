import 'server-only';

import { notFound } from 'next/navigation';

import { articlesOfRun, run } from '@/lib/collection';
import { getDb } from '@/lib/db';
import { getParam } from '@/lib/params';

import type { Article, CollectionRun } from '@/lib/collection';

/** What the detail of a run shows: its entry, the articles it recorded that are kept, and how many are not. */
export type RunDetailScreen = Readonly<{
  /** The owner's zone, in which the instants are written. */
  zone: string;
  run: CollectionRun;
  /** The articles that the run recorded and that are still kept, first collected first. */
  articles: readonly Article[];
  /** The new articles of the run that are no longer kept, purged or erased (COL-49, CA-COL-27). */
  noLongerKept: number;
}>;

/**
 * The detail of the collection run `taskRunId` (COL-48, COL-49): its entry with the result
 * of each source, the articles it recorded while they are kept, and the count of those that
 * are gone, its new articles less the kept ones. A run that the journal does not hold is not
 * found (CL-IHM-19); a server without a database is a deployment fault, which the error
 * screen shows.
 */
export async function readRunDetail(taskRunId: number): Promise<RunDetailScreen> {
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the collection journal: ${database.error.kind}.`);
  }
  const { db } = database;
  const entry = await run(db, taskRunId);
  if (entry === null) {
    notFound();
  }
  const articles = await articlesOfRun(db, taskRunId);
  return {
    zone: await getParam(db, 'display.timeZone'),
    run: entry,
    articles,
    noLongerKept: entry.totals.newArticles - articles.length,
  };
}
