// The owner's decisions on a type proposal born of detection, which come back to the
// articles linked to it (DET-36, TAX-18): a validation requeues them, a rejection makes
// them not relevant, and an attachment as an occurrence moves their facts to the entry.
import 'server-only';

import { and, eq, inArray } from 'drizzle-orm';

import { articleParts, classificationFacts, classificationResults } from '@/lib/db';
import { ok } from '@/lib/result';
import { now } from '@/lib/time';

import { deriveArticleStatus } from './article-status';
import { wakeQueue } from './classification-chain';
import { entryOutcome, LINKED } from './proposal-facts';

import type { NewClassificationFactRow } from './types';
import type { ArticleStatusRefusal } from '@/lib/collection';
import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';

/** The parts and articles of the facts that the classification results `resultIds` hold. */
async function partsOf(
  tx: Transaction,
  resultIds: readonly number[],
): Promise<readonly Readonly<{ partId: number; articleId: number }>[]> {
  return tx
    .selectDistinct({ partId: articleParts.id, articleId: articleParts.articleId })
    .from(classificationResults)
    .innerJoin(articleParts, eq(articleParts.id, classificationResults.articlePartId))
    .where(inArray(classificationResults.id, [...resultIds]));
}

/**
 * Gives `columns` to every fact linked to the proposal `typeId` (DET-36, TAX-18); the
 * number of those facts, and the ids of their parts and of their articles.
 */
async function setLinkedFacts(
  tx: Transaction,
  typeId: string,
  columns: Partial<NewClassificationFactRow>,
) {
  const changed = await tx
    .update(classificationFacts)
    .set(columns)
    .where(
      and(
        eq(classificationFacts.eventTypeId, typeId),
        eq(classificationFacts.outcome, LINKED.outcome),
      ),
    )
    .returning({ resultId: classificationFacts.classificationResultId });
  const resultIds = changed.map((fact) => fact.resultId);
  const parts = await partsOf(tx, resultIds);
  return {
    count: changed.length,
    partIds: parts.map((part) => part.partId),
    articleIds: parts.map((part) => part.articleId),
  };
}

/** Derives again the state of each of the articles `articleIds`, once each (COL-35, CL-DET-01). */
async function deriveArticles(
  tx: Transaction,
  articleIds: readonly number[],
): Promise<Result<void, ArticleStatusRefusal>> {
  const distinct = new Set(articleIds);
  for (const articleId of distinct) {
    const derived = await deriveArticleStatus(tx, articleId);
    if (!derived.ok) {
      return derived;
    }
  }
  return ok(undefined);
}

/**
 * On the validation of the type `typeId` born of a detection proposal, in the caller's
 * transaction `tx` (DET-36, DET-12, CL-DET-03, CL-DET-13): every fact linked to it is
 * superseded, and each classified part that holds one goes back to the queue as an
 * automatic reclassification triggered now, a new cycle with no attempt used, so that it
 * is classified again with the validated types as they now stand; a part already pending
 * keeps its place. The articles' states are derived again, which stops their retention
 * clock, and the wake plan is pulled. Gives the number of facts superseded.
 */
export async function requeueProposalArticles(
  tx: Transaction,
  typeId: string,
): Promise<Result<number, ArticleStatusRefusal>> {
  const { count, partIds, articleIds } = await setLinkedFacts(tx, typeId, {
    outcome: 'superseded',
  });
  const queued = await tx
    .update(articleParts)
    .set({
      status: 'pending',
      queueEntryKind: 'automatic_reclassification',
      queuedAt: new Date(now()),
      cycleAttempts: 0,
      notRelevantReason: null,
    })
    .where(and(inArray(articleParts.id, partIds), eq(articleParts.status, 'classified')))
    .returning({ id: articleParts.id });
  const derived = await deriveArticles(tx, articleIds);
  if (!derived.ok) {
    return derived;
  }
  if (queued.length > 0) {
    await wakeQueue(tx);
  }
  return ok(count);
}

/**
 * On the rejection of the proposal `typeId`, in the caller's transaction `tx` (DET-36,
 * CL-COL-08): every fact linked to it becomes not relevant « proposition rejetée », and
 * the articles' states are derived again, so that an article left with no other link,
 * attachment or pending part becomes not relevant and its retention clock starts. Gives
 * the number of facts released.
 */
export async function releaseRejectedProposalArticles(
  tx: Transaction,
  typeId: string,
): Promise<Result<number, ArticleStatusRefusal>> {
  const { count, articleIds } = await setLinkedFacts(tx, typeId, {
    outcome: 'not_relevant',
    notRelevantReason: 'proposal_rejected',
  });
  const derived = await deriveArticles(tx, articleIds);
  return derived.ok ? ok(count) : derived;
}

/**
 * After `taxonomy.attachAsOccurrence` absorbed the proposal `proposalId` into the entry
 * `entryId`, in the caller's transaction `tx` (TAX-18, DET-34, TEL-14): the facts linked
 * to the absorbed proposal move to the entry, still linked while it is a pending
 * proposal, and not relevant « type rejeté ou retiré » when it is a rejected or withdrawn
 * type; their articles' states are derived again. No fact is emitted. Gives the number of
 * facts moved.
 */
export async function moveProposalFacts(
  tx: Transaction,
  proposalId: string,
  entryId: string,
): Promise<Result<number, ArticleStatusRefusal>> {
  const outcome = await entryOutcome(tx, entryId);
  const { count, articleIds } = await setLinkedFacts(tx, proposalId, {
    eventTypeId: entryId,
    ...outcome,
  });
  const derived = await deriveArticles(tx, articleIds);
  return derived.ok ? ok(count) : derived;
}
