import 'server-only';

import { requestDerivation } from '@/lib/calendar-events';
import { reprefilterForPlayer } from '@/lib/detection';
import { confirmMapping, markMappingToEstablish, requestHistory } from '@/lib/games';
import { isLotActive } from '@/lib/navigation';
import { add } from '@/lib/players';
import { mapResult, ok } from '@/lib/result';

import type { DerivationRefusal } from '@/lib/calendar-events';
import type { ArticleStatusRefusal } from '@/lib/collection';
import type { Transaction } from '@/lib/db';
import type { ConfirmRefusal, MappingEstablished } from '@/lib/games';
import type { AddRefusal, NewNameVariant } from '@/lib/players';
import type { Result } from '@/lib/result';
import type { TaskKey } from '@/lib/wake-plan';

/** What the owner saves on the add-a-player screen (JOU-08, JOU-10). */
export type Addition = Readonly<{
  displayName: string;
  /** The current team chosen, which an addition requires (CL-JOU-20). */
  teamId: number | null;
  variants: readonly NewNameVariant[];
  /** The identity of the stats source that he confirms, or null when no candidate was chosen. */
  sourcePlayerRef: string | null;
}>;

/** The task keys to ask for once the transaction of an addition has committed. */
type RunsToRequest = readonly Extract<TaskKey, 'calendar-derivation' | 'statistics-fetch'>[];

/** The player added, and the runs that the caller requests after the commit, in this order. */
export type AdditionSaved = Readonly<{ playerId: string; runs: RunsToRequest }>;

type IdentityRefusal = ConfirmRefusal | MappingEstablished | DerivationRefusal;

/** Why an addition is refused, as the operation that refused it says it. */
export type AdditionRefusal = AddRefusal | IdentityRefusal | ArticleStatusRefusal;

/**
 * Confirms the identity chosen and records the full derivation of his calendar, or records
 * "mapping to establish", which calls for none: gives the run that follows, if any.
 */
async function settleIdentity(
  tx: Transaction,
  playerId: string,
  sourcePlayerRef: string | null,
): Promise<Result<RunsToRequest, IdentityRefusal>> {
  if (sourcePlayerRef === null) {
    return mapResult(await markMappingToEstablish(tx, { playerId }), () => []);
  }
  const confirmed = await confirmMapping(tx, { playerId, sourcePlayerRef });
  if (!confirmed.ok) {
    return confirmed;
  }
  const derivation = await requestDerivation(tx, {
    kind: 'full',
    player: playerId,
    cause: 'mapping_changed',
  });
  return mapResult(derivation, () => ['calendar-derivation'] as const);
}

/**
 * Saves an addition whole in the caller's transaction `tx`, the composed action of module
 * map section 1.7 (JOU-07, JOU-08, JOU-10): the player, refused beyond the maximum
 * (JOU-05); then the identity confirmed, refused when another followed player has it
 * (CA-JOU-08, CL-JOU-04), with the derivation of his calendar, or his mapping to establish;
 * then the seasons of his career, of which a stats source that is not configured queues
 * none and refuses nothing (CA-JOU-07). It creates no backtest request (JOU-07). Last, while
 * Lot 2 is active, the recent kept articles are read again for him (DET-07). A refusal
 * comes back as it was given, and the caller must return it, so that the transaction rolls
 * back whole. It asks for no run itself: it answers the ones to request after the commit.
 */
export async function addPlayerIn(
  tx: Transaction,
  { displayName, teamId, variants, sourcePlayerRef }: Addition,
): Promise<Result<AdditionSaved, AdditionRefusal>> {
  const added = await add(tx, { displayName, currentTeamId: teamId, variants });
  if (!added.ok) {
    return added;
  }
  const { playerId } = added.value;
  const identity = await settleIdentity(tx, playerId, sourcePlayerRef);
  if (!identity.ok) {
    return identity;
  }
  const history = await requestHistory(tx, { playerId, pendingCaseDays: [] });
  if (isLotActive(2)) {
    const reprefiltered = await reprefilterForPlayer(tx, playerId);
    if (!reprefiltered.ok) {
      return reprefiltered;
    }
  }
  const isHistoryQueued = history.ok && history.value.length > 0;
  return ok({
    playerId,
    runs: isHistoryQueued ? [...identity.value, 'statistics-fetch'] : identity.value,
  });
}
