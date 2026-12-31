// The parts of a corrected event's articles (DET-47): the results that attached the event
// leave the parts of its former player for those of its new one, with their provenance, and
// what the former player's parts still say about the event goes (detection data model §1.9).
import 'server-only';

import { and, asc, eq, inArray, isNull, ne, notExists, or } from 'drizzle-orm';

import {
  articleAttachments,
  articleParts,
  classificationFacts,
  classificationResults,
} from '@/lib/db';

import { recomputeStatuses } from './grouping-checks';

import type { ClassificationResultRow } from './types';
import type { Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

/** The correction of the player of a detected event: from whom, to whom, and when (DET-47). */
type PlayerMove = Readonly<{
  eventId: number;
  fromPlayerId: string;
  toPlayerId: string;
  correctedAt: EpochMs;
}>;

/** What attached an article to the event: the fact, its result, and the part that holds it. */
type AttachingFact = Readonly<{
  articleId: number;
  factId: number;
  resultId: number;
  partId: number;
}>;

/**
 * The results of a former player's part once the event has left it: the current one, null
 * when it moved and left no copy, and the earlier ones.
 */
type RemainingResults = Readonly<{ currentId: number | null; earlierIds: readonly number[] }>;

// The outcomes that give a fact no role: neither attached nor linked to a pending proposal.
const OUTCOMES_WITHOUT_ROLE = ['superseded', 'not_relevant'] as const;
// The reason of a fact that waits for its coverage threshold, which a later article still
// reads, whatever its age (CL-DET-27).
const WAITING_REASON = 'below_coverage_threshold';

/** The one row that a statement of this file has just written; without it, a bug. */
function writtenRow<T>([row]: readonly T[], what: string): T {
  if (row === undefined) {
    throw new Error(`The database holds no row for ${what}.`);
  }
  return row;
}

/**
 * What attached each article of the event, in ascending article id. An event without an
 * article, or a result outside the parts of the former player, is a bug of the caller.
 */
async function attachingFacts(
  tx: Transaction,
  { eventId, fromPlayerId }: PlayerMove,
): Promise<readonly AttachingFact[]> {
  const rows = await tx
    .select({
      articleId: articleAttachments.articleId,
      factId: classificationFacts.id,
      resultId: classificationResults.id,
      partId: articleParts.id,
      playerId: articleParts.playerId,
    })
    .from(articleAttachments)
    .innerJoin(
      classificationFacts,
      eq(classificationFacts.id, articleAttachments.classificationFactId),
    )
    .innerJoin(
      classificationResults,
      eq(classificationResults.id, classificationFacts.classificationResultId),
    )
    .innerJoin(articleParts, eq(articleParts.id, classificationResults.articlePartId))
    .where(eq(articleAttachments.playerEventId, eventId))
    .orderBy(asc(articleAttachments.articleId));
  if (rows.length === 0) {
    throw new Error(`The corrected event ${String(eventId)} has no attached article.`);
  }
  const stray = rows.find(({ playerId }) => playerId !== fromPlayerId);
  if (stray !== undefined) {
    throw new Error(
      `The result ${String(stray.resultId)} that attached the event ${String(eventId)} is not in a part of its former player.`,
    );
  }
  return rows;
}

/**
 * The new player's part of the article, ready to hold a result (DET-47, CL-DET-14): created
 * as the owner's when the article has none, and otherwise the one it has, where a pending
 * part keeps its place in the queue and any other is classified with no reason, since it now
 * holds a fact. The prefilter may create it at the same instant, so the row is read again.
 */
async function receivingPart(
  tx: Transaction,
  articleId: number,
  { toPlayerId, correctedAt }: PlayerMove,
): Promise<number> {
  await tx
    .insert(articleParts)
    .values({
      articleId,
      playerId: toPlayerId,
      recognizedBy: 'owner',
      recognizedAt: new Date(correctedAt),
      status: 'classified',
    })
    .onConflictDoNothing({ target: [articleParts.articleId, articleParts.playerId] });
  const parts = await tx
    .select({ id: articleParts.id })
    .from(articleParts)
    .where(and(eq(articleParts.articleId, articleId), eq(articleParts.playerId, toPlayerId)))
    .for('update');
  const part = writtenRow(parts, "the new player's part");
  await tx
    .update(articleParts)
    .set({ status: 'classified', notRelevantReason: null })
    .where(and(eq(articleParts.id, part.id), ne(articleParts.status, 'pending')));
  return part.id;
}

/**
 * Leaves in the former player's part the facts of the attaching result that do not concern
 * the event, under a copy of the result, its provenance and mark as they stood (DET-53).
 * A fact attached to another event stays, even one that designates this event (CL-DET-03).
 * The facts keep their rows, which attachments name. Gives the copy, or null when none stays.
 */
async function splitOtherFacts(
  tx: Transaction,
  { id, ...columns }: ClassificationResultRow,
  { eventId, factId }: Readonly<{ eventId: number; factId: number }>,
): Promise<number | null> {
  const facts = await tx
    .select({
      id: classificationFacts.id,
      outcome: classificationFacts.outcome,
      designatedEventId: classificationFacts.designatedEventId,
      supersededIntoEventId: classificationFacts.supersededIntoEventId,
    })
    .from(classificationFacts)
    .where(eq(classificationFacts.classificationResultId, id));
  const others = facts.filter(
    (fact) =>
      fact.id !== factId &&
      (fact.outcome === 'attached' ||
        (fact.designatedEventId !== eventId && fact.supersededIntoEventId !== eventId)),
  );
  if (others.length === 0) {
    return null;
  }
  const copies = await tx
    .insert(classificationResults)
    .values(columns)
    .returning({ id: classificationResults.id });
  const copy = writtenRow(copies, 'the copy of the moved result');
  await tx
    .update(classificationFacts)
    .set({ classificationResultId: copy.id })
    .where(
      inArray(
        classificationFacts.id,
        others.map((fact) => fact.id),
      ),
    );
  return copy.id;
}

/**
 * Moves the attaching result to the new player's part `toPartId` with its provenance, marked
 * with the instant of the correction (DET-47, DET-53, CL-DET-07). Gives the results that the
 * former player's part keeps, ranked as they stood before the move, by `classified_at` then
 * `id`: the copy takes the rank of the result that it was copied from.
 */
async function moveAttachingResult(
  tx: Transaction,
  { factId, resultId, partId }: AttachingFact,
  { eventId, correctedAt, toPartId }: PlayerMove & Readonly<{ toPartId: number }>,
): Promise<RemainingResults> {
  const results = await tx
    .select()
    .from(classificationResults)
    .where(eq(classificationResults.articlePartId, partId))
    .orderBy(asc(classificationResults.classifiedAt), asc(classificationResults.id));
  const ranked: (number | null)[] = [];
  for (const result of results) {
    ranked.push(
      result.id === resultId ? await splitOtherFacts(tx, result, { eventId, factId }) : result.id,
    );
  }
  await tx
    .update(classificationResults)
    .set({ articlePartId: toPartId, playerCorrectedAt: new Date(correctedAt) })
    .where(eq(classificationResults.id, resultId));
  return {
    currentId: ranked.at(-1) ?? null,
    earlierIds: ranked.slice(0, -1).filter((id) => id !== null),
  };
}

/**
 * Deletes what the former player's results still say about the event (DET-47): every fact
 * without a role of an earlier result, which may describe the fact that moved, except one
 * that waits for its coverage threshold (CL-DET-27); and in the current result the facts
 * that designate the event or were superseded into it. A fact attached to another event or
 * linked to a pending proposal stays (CL-DET-03).
 */
async function eraseTraces(
  tx: Transaction,
  { currentId, earlierIds }: RemainingResults,
  eventId: number,
): Promise<void> {
  const withoutRole = inArray(classificationFacts.outcome, [...OUTCOMES_WITHOUT_ROLE]);
  const notWaiting = or(
    isNull(classificationFacts.notRelevantReason),
    ne(classificationFacts.notRelevantReason, WAITING_REASON),
  );
  const namesEvent = or(
    eq(classificationFacts.designatedEventId, eventId),
    eq(classificationFacts.supersededIntoEventId, eventId),
  );
  await tx
    .delete(classificationFacts)
    .where(
      and(
        inArray(classificationFacts.classificationResultId, [...earlierIds]),
        withoutRole,
        notWaiting,
      ),
    );
  if (currentId === null) {
    return;
  }
  await tx
    .delete(classificationFacts)
    .where(and(eq(classificationFacts.classificationResultId, currentId), withoutRole, namesEvent));
}

/** Deletes the results of the part that hold no fact, then the part itself when it holds no result and is not pending. */
async function eraseEmptied(tx: Transaction, partId: number): Promise<void> {
  const facts = tx
    .select()
    .from(classificationFacts)
    .where(eq(classificationFacts.classificationResultId, classificationResults.id));
  await tx
    .delete(classificationResults)
    .where(and(eq(classificationResults.articlePartId, partId), notExists(facts)));
  const results = tx
    .select()
    .from(classificationResults)
    .where(eq(classificationResults.articlePartId, articleParts.id));
  await tx
    .delete(articleParts)
    .where(
      and(eq(articleParts.id, partId), ne(articleParts.status, 'pending'), notExists(results)),
    );
}

/**
 * Moves a detected event whose player the owner corrects from the parts of its former player
 * to those of its new one, on each article attached to it, in ascending article id (DET-47,
 * detection data model §1.9): the new player's part is created or kept; the result that
 * attached the event moves there with its provenance, marked `correctedAt` (DET-53,
 * CL-DET-07), its facts about anything else staying behind under a copy; the former player's
 * part loses what it still says about the event, then its empty results, then itself when
 * nothing is left; and the article's state is recomputed (CL-DET-01). It writes no event, no
 * attachment, no exposure count (CL-DET-14) and no recalculation, and leaves the parts of any
 * other player and of any other article alone.
 *
 * It takes no lock on a player: the caller holds the rows of the two players, then the row of
 * the event. An event without an attached article, or one that a result outside the former
 * player's parts attached, throws, so that the caller's transaction rolls back.
 */
export async function moveEventToPlayer(tx: Transaction, move: PlayerMove): Promise<void> {
  const attaching = await attachingFacts(tx, move);
  for (const fact of attaching) {
    const toPartId = await receivingPart(tx, fact.articleId, move);
    const remaining = await moveAttachingResult(tx, fact, { ...move, toPartId });
    await eraseTraces(tx, remaining, move.eventId);
    await eraseEmptied(tx, fact.partId);
  }
  await recomputeStatuses(
    tx,
    attaching.map(({ articleId }) => articleId),
  );
}
