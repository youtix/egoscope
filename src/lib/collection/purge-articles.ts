import 'server-only';

import { and, eq, isNotNull, lte, not, sql } from 'drizzle-orm';

import { articles, dedupTraces } from '@/lib/db';

import { linkDigest } from './dedup';
import { linkedToAProposal } from './erase';

import type { Transaction } from '@/lib/db';

// The traces that one insert writes. A Postgres statement binds at most 65,535 parameters,
// three for each trace, and one pass can delete far more articles than that allows: every
// article of weeks at once when `collection.notRelevantRetentionDays` is lowered.
const TRACES_PER_INSERT = 1000;

/**
 * Step 1: deletes the deduplication traces that expired, `collection.dedupTraceRetentionDays`
 * after the deletion of their article, and gives their number (COL-34). It runs before the
 * traces of the pass are written, so that an old trace is counted as expired and then
 * replaced.
 */
export async function expireTraces(tx: Transaction, cutoff: Date): Promise<number> {
  const expired = await tx
    .delete(dedupTraces)
    .where(lte(dedupTraces.articleDeletedAt, cutoff))
    .returning({ id: dedupTraces.id });
  return expired.length;
}

/** Writes `traces` a batch at a time, each replacing the trace that its link already has. */
async function writeTraces(tx: Transaction, traces: (typeof dedupTraces.$inferInsert)[]) {
  for (let start = 0; start < traces.length; start += TRACES_PER_INSERT) {
    await tx
      .insert(dedupTraces)
      .values(traces.slice(start, start + TRACES_PER_INSERT))
      .onConflictDoUpdate({
        target: dedupTraces.linkSha256,
        set: {
          firstCollectedAt: sql`excluded.first_collected_at`,
          articleDeletedAt: sql`excluded.article_deleted_at`,
        },
      });
  }
}

/**
 * Step 2: deletes the not-relevant articles whose retention clock started
 * `collection.notRelevantRetentionDays` ago or earlier, leaving for each a trace of its
 * cleaned link and first collection that replaces an older trace of the same link, and
 * gives their number (COL-34, COL-36, COL-38, CL-COL-08). An article to analyze, awaiting
 * classification, linked to a proposal or attached is never deleted, whatever its age.
 * Only a not-relevant article has a clock (`articles_retention_clock_check`): the status
 * is stated all the same, so that the partial index `articles_not_relevant_idx` serves the
 * selection. The article's sightings, parts, results and facts go by cascade.
 */
export async function deleteNotRelevantArticles(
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
  const traces = deleted.map(({ link, firstCollectedAt }) => ({
    linkSha256: linkDigest(link),
    firstCollectedAt,
    articleDeletedAt: deletedAt,
  }));
  await writeTraces(tx, traces);
  return deleted.length;
}

/**
 * Step 3: erases the excerpt of each attached article whose first collection was
 * `collection.notRelevantRetentionDays` ago or earlier, and moves its version on, unless a
 * fact of the article is linked to a pending proposal: that excerpt waits for the
 * decision (COL-37, DSN-09, CL-COL-08, CL-DSN-12). A part still pending does not hold it:
 * it is classified without the excerpt. Gives the number of excerpts erased.
 */
export async function eraseExcerpts(tx: Transaction, cutoff: Date): Promise<number> {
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
