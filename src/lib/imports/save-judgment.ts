// The first half of the save of an import (IMP-03, IMP-29, CL-IMP-20, CL-IHM-18): the locks, the
// preview computed again under them and its judgment, before the first write. Internal to the
// module, out of its barrel.
import 'server-only';

import { eq } from 'drizzle-orm';

import { backtestRequests, followedPlayers } from '@/lib/db';
import { err, ok } from '@/lib/result';

import { computePreview } from './preview-compute';
import { judgeSave } from './save-refusals';
import { isScopeSameOnceLocked } from './save-replacement';

import type { CheckInput, ComputedPreview } from './preview-compute';
import type { SaveConfirmations, SaveRefusal } from './save-refusals';
import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';

/** The largest identifier that the integer column of a request can hold. */
const MAX_REQUEST_ID = 2_147_483_647;

/** What a save takes: what the check takes, the digest of the preview that the screen shows, and what the owner confirmed. */
export type SaveInput = CheckInput &
  Readonly<{ shownDigest: string; confirmations: SaveConfirmations }>;

/**
 * Locks the row of the request's player, then the request's, in the order of every creator of
 * a request and of the withdrawal of a player; nothing for a request that does not exist.
 */
async function lockPlayerThenRequest(tx: Transaction, requestId: number): Promise<void> {
  // An identifier that the column cannot hold names no request, and would make Postgres throw.
  if (!Number.isSafeInteger(requestId) || Math.abs(requestId) > MAX_REQUEST_ID) {
    return;
  }
  const sameRequest = eq(backtestRequests.id, requestId);
  const [request] = await tx
    .select({ playerId: backtestRequests.playerId })
    .from(backtestRequests)
    .where(sameRequest);
  if (request === undefined) {
    return;
  }
  // `no key update`, neither weaker nor stronger: two saves would both hold a share lock, and
  // `update` would block the key check of a recalculation or a fetch that inserts rows of that
  // player, and could deadlock with it. No test on one connection can tell.
  await tx
    .select({ id: followedPlayers.id })
    .from(followedPlayers)
    .where(eq(followedPlayers.id, request.playerId))
    .for('no key update');
  await tx
    .select({ id: backtestRequests.id })
    .from(backtestRequests)
    .where(sameRequest)
    .for('update');
}

/**
 * The refusal of a replacement whose scope moved since the preview was computed: out of date,
 * with what the check answers now, even when it equals what the owner confirmed, since the
 * events to delete are others (IMP-29); or no such request.
 */
async function movedScopeRefusal(tx: Transaction, input: CheckInput): Promise<SaveRefusal> {
  const computed = await computePreview(tx, input);
  if (computed.ok) {
    return { kind: 'preview_out_of_date', checked: ok(computed.value.preview) };
  }
  const { error } = computed;
  return error.kind === 'request_not_found'
    ? error
    : { kind: 'preview_out_of_date', checked: err(error) };
}

/**
 * Locks and judges, in the caller's transaction `tx`, the save of the result that the owner
 * checked (IMP-03, IMP-07, IMP-08, IMP-24, IMP-25, IMP-28, IMP-29, CL-IMP-20, CL-IMP-28,
 * CL-IHM-18), and answers the computed preview to write from, or the refusal of the save. It
 * locks the player's row, then the request's, before it computes the preview, so that two
 * saves for one player run one after the other and the second sees what the first added. Once
 * the save is judged, it locks the events that a replacement deletes, and refuses the save
 * as out of date when they are no longer the ones announced, even with the same counts and the
 * same digest. After an answer that accepts the save, the caller holds these locks until its
 * transaction ends: the player, the request and the replaced events stay as they were
 * judged. Writes nothing, the journal included, so that every refusal comes before the first
 * write.
 */
export async function lockAndJudge(
  tx: Transaction,
  input: SaveInput,
): Promise<Result<ComputedPreview, SaveRefusal>> {
  await lockPlayerThenRequest(tx, input.requestId);
  const judged = judgeSave(await computePreview(tx, input), input);
  if (!judged.ok) {
    return judged;
  }
  const { preview, replacement } = judged.value;
  if (replacement === null) {
    return judged;
  }
  const isSame = await isScopeSameOnceLocked(tx, {
    playerId: preview.request.player.id,
    retainedPeriods: preview.coverage.retainedPeriods,
    replacement,
  });
  return isSame ? judged : err(await movedScopeRefusal(tx, input));
}
