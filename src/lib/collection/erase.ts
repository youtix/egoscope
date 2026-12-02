import 'server-only';

import { createHash } from 'node:crypto';

import { and, eq, exists, inArray, not, sql } from 'drizzle-orm';

import {
  articleAttachments,
  articleParts,
  articles,
  classificationFacts,
  classificationResults,
  dedupTraces,
} from '@/lib/db';
import { eraseDetailsAbout } from '@/lib/journal';

import type { Transaction } from '@/lib/db';
import type { SQL } from 'drizzle-orm';

/** The digest that a deduplication trace keeps of a cleaned link (COL-34). */
const linkDigest = (link: string): Uint8Array =>
  new Uint8Array(createHash('sha256').update(link).digest());

/**
 * The article is still attached to an event: after detection's eraser removed the
 * attachments to the erased event, to another one (COL-37, DSN-34).
 */
function attachedToAnEvent(tx: Transaction): SQL {
  const ofArticle = eq(articleAttachments.articleId, articles.id);
  return exists(
    tx
      .select({ one: sql`1` })
      .from(articleAttachments)
      .where(ofArticle),
  );
}

/**
 * A fact of the article is linked to a pending type proposal: only a pending proposal
 * holds a fact with that outcome (DET-36, CL-COL-16; detection.md section 2.1).
 */
function linkedToAProposal(tx: Transaction): SQL {
  const ofResult = eq(classificationResults.id, classificationFacts.classificationResultId);
  const ofPart = eq(articleParts.id, classificationResults.articlePartId);
  const ofArticle = eq(articleParts.articleId, articles.id);
  const linked = eq(classificationFacts.outcome, 'linked_to_proposal');
  const facts = tx
    .select({ one: sql`1` })
    .from(classificationFacts)
    .innerJoin(classificationResults, ofResult)
    .innerJoin(articleParts, ofPart)
    .where(and(ofArticle, linked));
  return exists(facts);
}

/** A part of the article, of whatever player, still waits for its classification (CL-COL-16). */
function pendingForAPlayer(tx: Transaction): SQL {
  const ofArticle = eq(articleParts.articleId, articles.id);
  const pending = eq(articleParts.status, 'pending');
  return exists(
    tx
      .select({ one: sql`1` })
      .from(articleParts)
      .where(and(ofArticle, pending)),
  );
}

/**
 * Deletes, among `articleIds`, every article that has none of the `roles`, at once and
 * with no record: its sightings, parts, results and facts go by cascade, a deduplication
 * trace of its link goes too and none is written, and the journal entries that name it
 * lose that reference. Gives the identifiers of the articles erased.
 */
async function eraseArticles(
  tx: Transaction,
  articleIds: readonly number[],
  roles: readonly SQL[],
): Promise<readonly number[]> {
  const withoutRoles = roles.map((role) => not(role));
  const erased = await tx
    .delete(articles)
    .where(and(inArray(articles.id, [...articleIds]), ...withoutRoles))
    .returning({ id: articles.id, link: articles.link });
  const digests = erased.map(({ link }) => linkDigest(link));
  await tx.delete(dedupTraces).where(inArray(dedupTraces.linkSha256, digests));
  for (const { id } of erased) {
    await eraseDetailsAbout(tx, { lot2Object: { kind: 'article', id } });
  }
  return erased.map(({ id }) => id);
}

/**
 * Erases, in the caller's transaction `tx`, the articles that an erasure of an event
 * detached from it (a withdrawal, an erasure by requalification or split, a merge), and
 * those alone, never a scan of other articles: keeps each one still attached to another
 * event, for that event, and deletes every other one at once, whatever its other roles,
 * a fact linked to a pending proposal or another player's pending part included, with no
 * deduplication trace and no journal mention left (COL-29, COL-37, DSN-34, CL-DSN-10,
 * CL-DSN-16, CL-TAX-09, CL-TRV-10). Gives the identifiers of the articles erased.
 */
export async function eraseDetachedArticles(
  tx: Transaction,
  articleIds: readonly number[],
): Promise<readonly number[]> {
  return eraseArticles(tx, articleIds, [attachedToAnEvent(tx)]);
}

/**
 * Erases, in the caller's transaction `tx`, each of `articleIds` left with no role (no
 * attachment, no fact linked to a pending proposal, no pending part) as an article of a
 * withdrawn event is erased, and leaves every other one with its roles: for a fact that
 * matches a withdrawal fingerprint, a player-data deletion, and the articles that an
 * event's erasure left with no part (COL-29, DSN-34, CL-COL-16, CL-DSN-10, CL-JOU-06,
 * CL-TRV-10). Gives the identifiers of the articles erased.
 */
export async function eraseArticlesWithoutRole(
  tx: Transaction,
  articleIds: readonly number[],
): Promise<readonly number[]> {
  return eraseArticles(tx, articleIds, [
    attachedToAnEvent(tx),
    linkedToAProposal(tx),
    pendingForAPlayer(tx),
  ]);
}
