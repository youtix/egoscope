import 'server-only';

import { and, eq, isNotNull, lt, lte, not, sql } from 'drizzle-orm';

import { articles, collectionSourceReads, dedupTraces, pressSourceDailyCounts } from '@/lib/db';
import { getParams } from '@/lib/params';
import { addDays, userDay } from '@/lib/time';

import { linkDigest } from './dedup';
import { linkedToAProposal } from './erase';

import type { Transaction } from '@/lib/db';
import type { EpochMs, IsoDate } from '@/lib/time';

/** What the purge is given: the instant of the pass, taken by its caller (TRV-72). */
type PurgeRequest = Readonly<{ now: EpochMs }>;

/**
 * What one purge of the collection removed: the three figures that the activity journal
 * records for the pass (CL-COL-12), then the source reads and the daily counts deleted.
 */
export type CollectionPurge = Readonly<{
  articleCount: number;
  excerptCount: number;
  traceCount: number;
  sourceReadCount: number;
  dailyCountCount: number;
}>;

const MS_PER_DAY = 86_400_000;

// The days a daily count of a source is kept: the largest value that
// `collection.indicatorWindowDays` allows (CL-COL-21, CL-TRV-16), so that every period the
// owner may choose finds all its days. The registry declares that bound as
// DAYS_PER_QUARTER, which `@/lib/params` does not export; a test ties the two.
const DAILY_COUNT_RETENTION_DAYS = 90;

/** The instant `days` days before `at`, as a column compares it. */
const daysBefore = (at: EpochMs, days: number): Date => new Date(at - days * MS_PER_DAY);

/**
 * Step 1: deletes the deduplication traces that expired, `collection.dedupTraceRetentionDays`
 * after the deletion of their article, and gives their number (COL-34). It runs before the
 * traces of the pass are written, so that an old trace is counted as expired and then
 * replaced.
 */
async function expireTraces(tx: Transaction, cutoff: Date): Promise<number> {
  const expired = await tx
    .delete(dedupTraces)
    .where(lte(dedupTraces.articleDeletedAt, cutoff))
    .returning({ id: dedupTraces.id });
  return expired.length;
}

/**
 * Step 2: deletes the not-relevant articles whose retention clock started
 * `collection.notRelevantRetentionDays` ago or earlier, leaving for each a trace of its
 * cleaned link and first collection that replaces an older trace of the same link, and
 * gives their number (COL-34, COL-36, COL-38, CL-COL-08). Only the status `not_relevant`
 * is deleted: an article to analyze, awaiting classification, linked to a proposal or
 * attached never is, whatever its age, and an attached article could not be (its
 * attachments restrict the deletion). The article's sightings, parts, results and facts go
 * by cascade.
 */
async function deleteNotRelevantArticles(
  tx: Transaction,
  cutoff: Date,
  deletedAt: Date,
): Promise<number> {
  const deleted = await tx
    .delete(articles)
    .where(
      and(
        eq(articles.processingStatus, 'not_relevant'),
        lte(articles.retentionClockStartedAt, cutoff),
      ),
    )
    .returning({ link: articles.link, firstCollectedAt: articles.firstCollectedAt });
  if (deleted.length === 0) {
    return 0;
  }
  const traces = deleted.map(({ link, firstCollectedAt }) => ({
    linkSha256: linkDigest(link),
    firstCollectedAt,
    articleDeletedAt: deletedAt,
  }));
  await tx
    .insert(dedupTraces)
    .values(traces)
    .onConflictDoUpdate({
      target: dedupTraces.linkSha256,
      set: {
        firstCollectedAt: sql`excluded.first_collected_at`,
        articleDeletedAt: sql`excluded.article_deleted_at`,
      },
    });
  return deleted.length;
}

/**
 * Step 3: erases the excerpt of each attached article whose first collection was
 * `collection.notRelevantRetentionDays` ago or earlier, and moves its version on, unless a
 * fact of the article is linked to a pending proposal: that excerpt waits for the
 * decision (COL-37, DSN-09, CL-COL-08, CL-DSN-12). A part still pending does not hold it:
 * it is classified without the excerpt. Gives the number of excerpts erased.
 */
async function eraseExcerpts(tx: Transaction, cutoff: Date): Promise<number> {
  const waitsForProposal = linkedToAProposal(tx);
  const erased = await tx
    .update(articles)
    .set({ excerpt: null, rowVersion: sql`${articles.rowVersion} + 1` })
    .where(
      and(
        eq(articles.processingStatus, 'attached'),
        isNotNull(articles.excerpt),
        lte(articles.firstCollectedAt, cutoff),
        not(waitsForProposal),
      ),
    )
    .returning({ id: articles.id });
  return erased.length;
}

/**
 * Deletes the source reads older than `journal.retentionDays`; the collection gaps and
 * the deactivation periods stay (COL-46, COL-50). Gives the number of reads deleted.
 */
async function deleteSourceReads(tx: Transaction, cutoff: Date): Promise<number> {
  const deleted = await tx
    .delete(collectionSourceReads)
    .where(lt(collectionSourceReads.readAt, cutoff))
    .returning({ id: collectionSourceReads.id });
  return deleted.length;
}

/**
 * Deletes the daily counts of the sources of the days before the owner's today minus 90
 * days, the comparison that detection's purge of the exposure counts makes (CL-COL-21,
 * CL-JOU-19, CL-TRV-16). Gives the number of daily counts deleted.
 */
async function deleteDailyCounts(tx: Transaction, today: IsoDate): Promise<number> {
  const deleted = await tx
    .delete(pressSourceDailyCounts)
    .where(lt(pressSourceDailyCounts.collectedOn, addDays(today, -DAILY_COUNT_RETENTION_DAYS)))
    .returning({ id: pressSourceDailyCounts.id });
  return deleted.length;
}

/**
 * The Lot 2 step of the daily purge for the news collection, in the purge's transaction
 * `tx` and at the instant `now` it is given (COL-34, COL-36, COL-37, COL-38, COL-50,
 * DSN-09, CL-COL-08, CL-COL-12): it reads its terms itself, `collection.dedupTraceRetentionDays`,
 * `collection.notRelevantRetentionDays`, `journal.retentionDays` and the owner's zone, and
 * runs, in this order, the expiry of the old traces, the deletion of the not-relevant
 * articles with a trace each, the erasure of the excerpts of attached articles, the
 * deletion of the source reads and that of the daily counts. A second pass at the same
 * instant deletes nothing more. It writes no journal entry: its caller journals the three
 * figures of CL-COL-12, and the exposure counts and detection runs are detection's own
 * steps. Gives the figures of every step.
 */
export async function purgeExpired(
  tx: Transaction,
  { now }: PurgeRequest,
): Promise<CollectionPurge> {
  const params = await getParams(tx);
  const traceCount = await expireTraces(
    tx,
    daysBefore(now, params.get('collection.dedupTraceRetentionDays')),
  );
  const retentionEnd = daysBefore(now, params.get('collection.notRelevantRetentionDays'));
  const articleCount = await deleteNotRelevantArticles(tx, retentionEnd, new Date(now));
  const excerptCount = await eraseExcerpts(tx, retentionEnd);
  const sourceReadCount = await deleteSourceReads(
    tx,
    daysBefore(now, params.get('journal.retentionDays')),
  );
  const dailyCountCount = await deleteDailyCounts(tx, userDay(now, params.get('display.timeZone')));
  return { articleCount, excerptCount, traceCount, sourceReadCount, dailyCountCount };
}
