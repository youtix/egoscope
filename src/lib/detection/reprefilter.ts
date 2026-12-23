// The re-prefilter (DET-07): the recent kept articles read again for one player, after he
// was added or reactivated or after a variant of his was saved. Split from prefilter.ts
// for its size; the first prefilter of an article stays there.
import 'server-only';

import { and, eq, gte, isNull, ne, or, sql } from 'drizzle-orm';

import { countPrefilterKept } from '@/lib/collection';
import { articleParts, articles } from '@/lib/db';
import { ok } from '@/lib/result';
import { now } from '@/lib/time';

import { deriveArticleStatus } from './article-status';
import { wakeQueue } from './classification-chain';
import { countExposure } from './exposure';
import { isNameCited, matchNames } from './name-matcher';
import { collectionDay, queuedNow, textsOf } from './prefilter';
import { searchUnderLock } from './prefilter-search';

import type { ArticleText } from './prefilter';
import type { ArticleStatusRefusal } from '@/lib/collection';
import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';

const DAY_MS = 86_400_000;

/** What a re-prefilter did: the number of articles that joined the queue for the player (DET-07). */
export type Reprefiltered = Readonly<{ articlesQueued: number }>;

/** A recent kept article that the player has no live part of: none, or a closed one (CL-DET-23). */
type Candidate = ArticleText & Readonly<{ hasClosedPart: boolean; wasKeptBefore: boolean }>;

/**
 * The kept articles already prefiltered whose retained instant is no older than
 * `collection.maxArticleAgeDays` (DET-07), on which the player `playerId` has no part or a
 * closed one; each says whether the prefilter kept it before, for any player.
 */
async function candidatesFor(
  tx: Transaction,
  playerId: string,
  maxAgeDays: number,
): Promise<readonly Candidate[]> {
  const keptBefore = sql<boolean>`exists (select 1 from ${articleParts} where ${articleParts.articleId} = ${articles.id} and ${articleParts.recognizedBy} = 'prefilter')`;
  const oldest = new Date(now() - maxAgeDays * DAY_MS);
  const withoutLivePart = or(isNull(articleParts.id), eq(articleParts.status, 'closed'));
  const recentAndPrefiltered = and(
    ne(articles.processingStatus, 'to_analyze'),
    gte(articles.retainedPublishedAt, oldest),
    withoutLivePart,
  );
  return tx
    .select({
      id: articles.id,
      title: articles.title,
      excerpt: articles.excerpt,
      firstCollectedAt: articles.firstCollectedAt,
      hasClosedPart: sql<boolean>`${articleParts.id} is not null`,
      wasKeptBefore: keptBefore,
    })
    .from(articles)
    .leftJoin(
      articleParts,
      and(eq(articleParts.articleId, articles.id), eq(articleParts.playerId, playerId)),
    )
    .where(recentAndPrefiltered);
}

/**
 * Queues the article for the player `playerId` alone, as an automatic reclassification
 * (DET-07, CL-DET-14, CL-DET-23): his closed part reopens, with no new exposure count;
 * otherwise a new part, one more article in his exposure count and, for an article the
 * prefilter never kept, one in its first source's prefilter counter. Then its state.
 */
async function queueFor(
  tx: Transaction,
  candidate: Candidate,
  { playerId, zone }: Readonly<{ playerId: string; zone: string }>,
): Promise<Result<unknown, ArticleStatusRefusal>> {
  const queued = queuedNow('automatic_reclassification');
  if (candidate.hasClosedPart) {
    await tx
      .update(articleParts)
      .set({ ...queued, notRelevantReason: null, cycleAttempts: 0 })
      .where(and(eq(articleParts.articleId, candidate.id), eq(articleParts.playerId, playerId)));
  } else {
    await tx.insert(articleParts).values({ articleId: candidate.id, playerId, ...queued });
    await countExposure(tx, [playerId], collectionDay(candidate, zone));
    if (!candidate.wasKeptBefore) {
      // An indicator only: a day whose counter is missing or full leaves the article as it is.
      await countPrefilterKept(tx, candidate.id);
    }
  }
  return deriveArticleStatus(tx, candidate.id);
}

/**
 * Re-prefilters, for the player `playerId` alone, the recent kept articles that
 * `isSelected` keeps, with the names of every active player so that a shared variant
 * follows DET-04, read under the prefilter's lock: an article that a prefilter run holds
 * is re-read once that run's transaction ends. Then pulls the wake plan once parts joined
 * the queue.
 */
async function reprefilter(
  tx: Transaction,
  playerId: string,
  isSelected: (texts: readonly string[]) => boolean,
): Promise<Result<Reprefiltered, ArticleStatusRefusal>> {
  const search = await searchUnderLock(tx);
  const candidates = await candidatesFor(tx, playerId, search.maxAgeDays);
  const recognized = candidates.filter(
    (candidate) =>
      isSelected(textsOf(candidate)) &&
      matchNames(textsOf(candidate), search.players).includes(playerId),
  );
  for (const candidate of recognized) {
    const status = await queueFor(tx, candidate, { playerId, zone: search.zone });
    if (!status.ok) {
      return status;
    }
  }
  if (recognized.length > 0) {
    await wakeQueue(tx);
  }
  return ok({ articlesQueued: recognized.length });
}

/**
 * Re-prefilters, after the player `playerId` was added or reactivated, the kept articles
 * already prefiltered whose retained instant is no older than
 * `collection.maxArticleAgeDays`, for him alone (DET-07, JOU-09, JOU-18, JOU-20,
 * CL-DET-14, CL-DET-23), in the caller's transaction `tx`: each article that cites him
 * and holds no live part of his gets a pending part of automatic reclassification, his
 * closed part reopening; a « non pertinent » article becomes « en attente de
 * classification » and its retention clock stops. A paused or withdrawn player is never
 * recognized. Pulls the wake plan once parts joined the queue. Gives the number of
 * articles queued for him, or the refusal of an article's state.
 */
export async function reprefilterForPlayer(
  tx: Transaction,
  playerId: string,
): Promise<Result<Reprefiltered, ArticleStatusRefusal>> {
  return reprefilter(tx, playerId, () => true);
}

/**
 * Re-prefilters, after the variant `variant` was saved for the player `playerId`, the
 * recent kept articles that cite that variant, for him alone (DET-07, JOU-09, CA-DET-05),
 * in the caller's transaction `tx`, as `reprefilterForPlayer` does: an ambiguous variant
 * still needs a clue, and a shared one follows DET-04.
 */
export async function reprefilterForVariant(
  tx: Transaction,
  playerId: string,
  variant: string,
): Promise<Result<Reprefiltered, ArticleStatusRefusal>> {
  return reprefilter(tx, playerId, (texts) => isNameCited(texts, variant));
}
