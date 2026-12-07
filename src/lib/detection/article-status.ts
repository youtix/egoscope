// The processing state of an article, which detection derives from the results of its
// parts and writes through collection after every change of a part (COL-35, CL-DET-01,
// CL-COL-08). Split from queue.ts for its size.
import 'server-only';

import { eq } from 'drizzle-orm';

import { setArticleStatus } from '@/lib/collection';
import { articleParts, articles, classificationFacts, classificationResults } from '@/lib/db';
import { err } from '@/lib/result';
import { now, toEpochMs } from '@/lib/time';

import type { ArticlePartRow, ClassificationFactRow } from './types';
import type {
  ArticleRow,
  ArticleStatusChange,
  ArticleStatusRefusal,
  NotRelevantReason,
} from '@/lib/collection';
import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { EpochMs } from '@/lib/time';

type ProcessingStatus = ArticleRow['processingStatus'];

// The reason of an article in which the prefilter recognizes nobody, which has no part
// and whose retention clock runs from its first collection (CL-DET-01, CL-COL-08).
const PREFILTER_REASON = 'no_followed_player';

/** The state of an article in the order of CL-DET-01: attached, linked to a proposal, awaiting classification, not relevant. */
function stateOf(
  statuses: readonly ArticlePartRow['status'][],
  outcomes: readonly ClassificationFactRow['outcome'][],
): ProcessingStatus {
  if (outcomes.includes('attached')) {
    return 'attached';
  }
  if (outcomes.includes('linked_to_proposal')) {
    return 'linked_to_proposal';
  }
  return statuses.includes('pending') ? 'awaiting_classification' : 'not_relevant';
}

/**
 * The start of a not-relevant article's retention clock (CL-COL-08): its first
 * collection when the prefilter recognized nobody in it, so that it has no part and never
 * waited; otherwise the instant it last became not relevant, kept while it stays so, even
 * when every part was closed for a player paused or withdrawn (CL-DET-23).
 */
function clockOf(
  hasNoPart: boolean,
  article: Readonly<{ clock: Date | null; firstCollectedAt: Date }>,
): EpochMs {
  if (hasNoPart) {
    return toEpochMs(article.firstCollectedAt.getTime());
  }
  return article.clock === null ? now() : toEpochMs(article.clock.getTime());
}

/**
 * Derives the processing state of the article `articleId` from its parts and their facts
 * and writes it, with every distinct reason of its parts and facts and the start of its
 * retention clock, in the caller's transaction `tx` through `collection.setArticleStatus`
 * (COL-35, CL-DET-01, CL-COL-08): « rattaché » if a fact is attached; else « lié à une
 * proposition » if a fact is linked to a pending proposal; else « en attente de
 * classification » if a part is pending; else « non pertinent », with the reason « aucun
 * joueur suivi » and the clock at its first collection when the prefilter recognized
 * nobody, and otherwise the clock at the instant it became so, since it waited. Detection
 * calls it after every change of a part. Gives the state written, or why it was not.
 */
export async function deriveArticleStatus(
  tx: Transaction,
  articleId: number,
): Promise<Result<ProcessingStatus, ArticleStatusRefusal>> {
  const [article] = await tx
    .select({
      clock: articles.retentionClockStartedAt,
      firstCollectedAt: articles.firstCollectedAt,
    })
    .from(articles)
    .where(eq(articles.id, articleId));
  if (article === undefined) {
    return err('article_not_found');
  }
  const parts = await tx
    .select({ status: articleParts.status, reason: articleParts.notRelevantReason })
    .from(articleParts)
    .where(eq(articleParts.articleId, articleId));
  const facts = await tx
    .select({ outcome: classificationFacts.outcome, reason: classificationFacts.notRelevantReason })
    .from(classificationFacts)
    .innerJoin(
      classificationResults,
      eq(classificationResults.id, classificationFacts.classificationResultId),
    )
    .innerJoin(articleParts, eq(articleParts.id, classificationResults.articlePartId))
    .where(eq(articleParts.articleId, articleId));
  const found = [...parts, ...facts]
    .map(({ reason }) => reason)
    .filter((reason) => reason !== null);
  const hasNoPart = parts.length === 0;
  const reasons: readonly NotRelevantReason[] = hasNoPart ? [PREFILTER_REASON] : found;
  const status = stateOf(
    parts.map((part) => part.status),
    facts.map((fact) => fact.outcome),
  );
  const change: ArticleStatusChange =
    status === 'not_relevant'
      ? { status, reasons, retentionClockStartedAt: clockOf(hasNoPart, article) }
      : { status, reasons };
  return setArticleStatus(tx, articleId, change);
}
