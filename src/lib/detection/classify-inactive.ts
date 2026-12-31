// The parts of an item of the queue whose player is no longer active, which are closed
// without a call to the language model (CL-DET-23). Internal to the module, for the
// classification of the queue. Split from classify-request.ts for its size.
import 'server-only';

import { asc, eq, inArray } from 'drizzle-orm';

import { articleParts, followedPlayers } from '@/lib/db';

import { deriveArticleStatus } from './article-status';

import type { QueueItem } from './queue';
import type { Transaction } from '@/lib/db';

/** Writes the closure of the parts `ids` of one article and derives its status again. */
async function closeParts(tx: Transaction, articleId: number, ids: number[]): Promise<void> {
  await tx
    .update(articleParts)
    .set({
      status: 'closed',
      notRelevantReason: 'no_followed_player',
      queueEntryKind: null,
      queuedAt: null,
      classificationFailedAt: null,
    })
    .where(inArray(articleParts.id, ids));
  const derived = await deriveArticleStatus(tx, articleId);
  if (!derived.ok) {
    throw new Error(
      `The status of article ${String(articleId)} was not written: ${derived.error}.`,
    );
  }
}

/**
 * Closes, without a call, the pending parts of `item` whose player is paused or withdrawn
 * (CL-DET-23), in the caller's transaction `tx`: each is `closed` with the reason
 * `no_followed_player`, its queue fields and its failure mark cleared, its attempts kept, and
 * the status of the article is derived again. It locks the item's parts, in ascending
 * identifier, before it judges them, and no player's row: a player paused just after is closed
 * at the next submission. Answers the number of parts closed; when none, it writes nothing.
 */
export async function closeInactiveParts(tx: Transaction, item: QueueItem): Promise<number> {
  const locked = await tx
    .select({
      id: articleParts.id,
      status: articleParts.status,
      playerStatus: followedPlayers.status,
    })
    .from(articleParts)
    .innerJoin(followedPlayers, eq(followedPlayers.id, articleParts.playerId))
    .where(inArray(articleParts.id, [...item.partIds]))
    .orderBy(asc(articleParts.id))
    .for('update', { of: articleParts });
  const closed = locked
    .filter(({ status, playerStatus }) => status === 'pending' && playerStatus !== 'active')
    .map(({ id }) => id);
  if (closed.length > 0) {
    await closeParts(tx, item.articleId, closed);
  }
  return closed.length;
}
