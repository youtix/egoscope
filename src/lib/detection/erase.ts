// Detection's part of the erasure of an event (detection data model §1.9): the event's
// attachments, every answer that names or describes it, what they leave empty, and, through
// collection, the articles that nothing keeps any more.
import 'server-only';

import { and, eq, inArray, isNull, ne, notExists, notInArray, or } from 'drizzle-orm';

import { eraseArticlesWithoutRole, eraseDetachedArticles } from '@/lib/collection';
import {
  articleAttachments,
  articleParts,
  articles,
  classificationFacts,
  classificationResults,
  events,
} from '@/lib/db';
import { ok } from '@/lib/result';
import { eraseOccurrencesOf } from '@/lib/taxonomy';

import { recomputeStatuses } from './grouping-checks';

import type { Transaction } from '@/lib/db';
import type { Ok } from '@/lib/result';

/** An article of the erased events: whether it goes with them, being attached to no other. */
type ArticleOfEvents = Readonly<{ id: number; link: string; goes: boolean }>;

/** A part that the erasure reaches, with its article. */
type ReachedPart = Readonly<{ id: number; articleId: number }>;

// The outcomes that give a fact no role: neither attached nor linked to a pending proposal.
const OUTCOMES_WITHOUT_ROLE = ['superseded', 'not_relevant'] as const;
// The reason of a fact that waits for its coverage threshold, which a later article still
// reads, whatever its age (CL-DET-27).
const WAITING_REASON = 'below_coverage_threshold';

/**
 * The articles attached to one of `eventIds`, each with its link and whether it goes with
 * those events, being attached to no event outside the list (COL-37, DSN-34). Read before
 * the attachments are deleted.
 */
async function articlesOfEvents(
  tx: Transaction,
  eventIds: readonly number[],
): Promise<readonly ArticleOfEvents[]> {
  const ofEvents = inArray(articleAttachments.playerEventId, [...eventIds]);
  const attached = await tx
    .selectDistinct({ id: articles.id, link: articles.link })
    .from(articleAttachments)
    .innerJoin(articles, eq(articles.id, articleAttachments.articleId))
    .where(ofEvents);
  const ids = attached.map(({ id }) => id);
  const elsewhere = await tx
    .select({ articleId: articleAttachments.articleId })
    .from(articleAttachments)
    .where(
      and(
        inArray(articleAttachments.articleId, ids),
        notInArray(articleAttachments.playerEventId, [...eventIds]),
      ),
    );
  const kept = new Set(elsewhere.map(({ articleId }) => articleId));
  return attached.map(({ id, link }) => ({ id, link, goes: !kept.has(id) }));
}

/**
 * Deletes the attachments of the event with the facts that made them, then every fact, in
 * whichever part, that designates the event, matched it or was superseded into it (steps 1
 * and 2). A fact attached to another event stays for that event, even one that designates
 * this one (CL-DET-03): its reference goes with the event's row. Gives the results that held
 * a deleted fact.
 */
async function eraseFactsOfEvent(tx: Transaction, eventId: number): Promise<readonly number[]> {
  const attaching = await tx
    .delete(articleAttachments)
    .where(eq(articleAttachments.playerEventId, eventId))
    .returning({ factId: articleAttachments.classificationFactId });
  const attached = inArray(
    classificationFacts.id,
    attaching.map(({ factId }) => factId),
  );
  const namesEvent = or(
    eq(classificationFacts.designatedEventId, eventId),
    eq(classificationFacts.matchedHistoricalEventId, eventId),
    eq(classificationFacts.supersededIntoEventId, eventId),
  );
  const notAttached = ne(classificationFacts.outcome, 'attached');
  const erased = await tx
    .delete(classificationFacts)
    .where(or(attached, and(namesEvent, notAttached)))
    .returning({ resultId: classificationFacts.classificationResultId });
  return erased.map(({ resultId }) => resultId);
}

/**
 * The parts whose earlier answers may describe the event: those of the results `resultIds`,
 * which held one of its facts, and those of its player on the articles detached from it.
 */
async function partsReached(
  tx: Transaction,
  eventId: number,
  {
    resultIds,
    articleIds,
  }: Readonly<{ resultIds: readonly number[]; articleIds: readonly number[] }>,
): Promise<readonly ReachedPart[]> {
  const held = await tx
    .select({ partId: classificationResults.articlePartId })
    .from(classificationResults)
    .where(inArray(classificationResults.id, [...resultIds]));
  const heldFact = inArray(
    articleParts.id,
    held.map(({ partId }) => partId),
  );
  const ofItsPlayer = and(
    inArray(articleParts.articleId, [...articleIds]),
    eq(articleParts.playerId, events.playerId),
  );
  return tx
    .select({ id: articleParts.id, articleId: articleParts.articleId })
    .from(articleParts)
    .innerJoin(events, eq(events.id, eventId))
    .where(or(heldFact, ofItsPlayer));
}

/**
 * Clears the parts `partIds` of their answers without a role, superseded or not relevant,
 * but for one that waits for its coverage threshold (CL-DET-27), then deletes each of their
 * results left with no fact, and each of the parts left with no result that is not pending
 * (step 3): what stays is attached to another event, linked to a pending proposal or waiting.
 */
async function clearParts(tx: Transaction, partIds: readonly number[]): Promise<void> {
  const resultsOfParts = tx
    .select({ id: classificationResults.id })
    .from(classificationResults)
    .where(inArray(classificationResults.articlePartId, [...partIds]));
  const notWaiting = or(
    isNull(classificationFacts.notRelevantReason),
    ne(classificationFacts.notRelevantReason, WAITING_REASON),
  );
  await tx
    .delete(classificationFacts)
    .where(
      and(
        inArray(classificationFacts.classificationResultId, resultsOfParts),
        inArray(classificationFacts.outcome, [...OUTCOMES_WITHOUT_ROLE]),
        notWaiting,
      ),
    );
  const facts = tx
    .select()
    .from(classificationFacts)
    .where(eq(classificationFacts.classificationResultId, classificationResults.id));
  await tx
    .delete(classificationResults)
    .where(and(inArray(classificationResults.articlePartId, [...partIds]), notExists(facts)));
  const results = tx
    .select()
    .from(classificationResults)
    .where(eq(classificationResults.articlePartId, articleParts.id));
  await tx
    .delete(articleParts)
    .where(
      and(
        inArray(articleParts.id, [...partIds]),
        ne(articleParts.status, 'pending'),
        notExists(results),
      ),
    );
}

/** Those of `articleIds` that no part is left of, whoever its player. */
async function withoutPart(
  tx: Transaction,
  articleIds: readonly number[],
): Promise<readonly number[]> {
  const parts = await tx
    .select({ articleId: articleParts.articleId })
    .from(articleParts)
    .where(inArray(articleParts.articleId, [...articleIds]));
  const withPart = new Set(parts.map(({ articleId }) => articleId));
  return articleIds.filter((id) => !withPart.has(id));
}

/**
 * Erases the articles that the event leaves (step 5): those `detached` from it that source no
 * other event, whatever their other roles, once the type occurrences that copied their link
 * are gone (COL-37, DSN-34 over DSN-09); then, of the `others` that held one of its facts,
 * those left with no part and no other role (CL-COL-16). Gives the articles erased.
 */
async function eraseArticlesLeft(
  tx: Transaction,
  detached: readonly ArticleOfEvents[],
  others: readonly number[],
): Promise<ReadonlySet<number>> {
  await eraseOccurrencesOf(
    tx,
    detached.filter(({ goes }) => goes).map(({ link }) => link),
  );
  const withEvent = await eraseDetachedArticles(
    tx,
    detached.map(({ id }) => id),
  );
  const withoutRole = await eraseArticlesWithoutRole(tx, await withoutPart(tx, others));
  return new Set([...withEvent, ...withoutRole]);
}

/**
 * Detection's entry in the event erasers list (module map section 1.10): erases, in the
 * erasure's transaction `tx`, what detection and collection hold of the event `eventId`, for
 * a withdrawal and every other erasure of an event (DET-51, DSN-27, DSN-34, COL-37,
 * CL-COL-16, CL-DSN-16, CL-TAX-09; detection data model §1.9). It deletes the event's
 * attachments, the facts that attached, designated, matched or were superseded into it, the
 * earlier answers of the parts that held one and of its player's parts on its articles, and
 * the results and parts left empty; it erases, with no deduplication trace, the articles
 * that sourced this event alone and the others left with no part and no other role; and it
 * recomputes the state of every article it reached that stays (CL-DET-01).
 *
 * It leaves the event's row, whose corrections and status changes go with it, to
 * `events.eraseEvent`, which the attachments would block; it writes no journal entry, no fact
 * to notify and no recalculation. It takes no lock: the caller holds the rows of the player,
 * then of the event. It refuses nothing.
 */
export async function eraseEventData(tx: Transaction, eventId: number): Promise<Ok<undefined>> {
  const detached = await articlesOfEvents(tx, [eventId]);
  const detachedIds = detached.map(({ id }) => id);
  const resultIds = await eraseFactsOfEvent(tx, eventId);
  const parts = await partsReached(tx, eventId, { resultIds, articleIds: detachedIds });
  await clearParts(
    tx,
    parts.map(({ id }) => id),
  );
  const reached = new Set([...detachedIds, ...parts.map(({ articleId }) => articleId)]);
  const others = [...reached].filter((id) => !detachedIds.includes(id));
  const erased = await eraseArticlesLeft(tx, detached, others);
  await recomputeStatuses(
    tx,
    [...reached].filter((id) => !erased.has(id)),
  );
  return ok(undefined);
}
