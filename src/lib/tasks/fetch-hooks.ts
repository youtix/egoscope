// The hooks of the fetch queue (module map §2.4 `games` and §4 `statistics-fetch`,
// `statistics-update`): what the two statistics tasks record, in the transaction of the unit
// whose rows called for it, when a unit changes cases, a team history or a player's history.
// Each hook records and wakes the task that does the work; none does the work itself.
import { requestDerivation } from '@/lib/calendar-events';
import { ok } from '@/lib/result';
import { requestRecalculation } from '@/lib/sensitivity';

import type { DerivationRefusal } from '@/lib/calendar-events';
import type { Transaction } from '@/lib/db';
import type { CasesChanges, FetchQueueHooks } from '@/lib/games';
import type { Result } from '@/lib/result';
import type { PlayerId } from '@/lib/stats-engine';

/**
 * One recalculation job per change of the unit, in the list's order, statistics correction,
 * then new cases, then baseline updated, each with its own cause, since a job carries
 * exactly one (CL-SEN-16, CL-SEN-17, SEN-34 item b).
 */
async function onCasesChanged(
  tx: Transaction,
  changes: CasesChanges,
): Promise<Result<undefined, DerivationRefusal>> {
  for (const { scope, cause } of changes) {
    // One after the other: the jobs run in the order they are recorded.
    await requestRecalculation(tx, scope, cause);
  }
  return ok(undefined);
}

/** A full derivation of the player's calendar events, his team history having changed (CL-TAX-19, CL-JOU-03). */
async function onTeamHistoryChanged(
  tx: Transaction,
  playerId: PlayerId,
): Promise<Result<undefined, DerivationRefusal>> {
  return requestDerivation(tx, { player: playerId, kind: 'full', cause: 'team_history_changed' });
}

/**
 * A full derivation of the player's calendar events, a season of his history being stored
 * for the first time (CL-TAX-19, CL-STA-25). It records no recalculation of its own: the
 * unit's changes of cases record those, and the derivation records one for what it creates.
 */
async function onHistoryStored(
  tx: Transaction,
  playerId: PlayerId,
): Promise<Result<undefined, DerivationRefusal>> {
  return requestDerivation(tx, { player: playerId, kind: 'full', cause: 'history_stored' });
}

/**
 * The hooks that the statistics fetch and the statistics update pass to
 * `games.processFetchQueue` (module map §2.4 and §4; CL-SEN-16, CL-SEN-17, CL-TAX-19,
 * TRV-30): a unit's changes of cases record one recalculation job per cause, in order; a
 * changed team history and a newly stored season of a player's history each record a full
 * calendar derivation request for him. The derivation and the recalculation tasks, woken
 * by these records, do the work; a rollback of the unit leaves none of them.
 */
export const fetchQueueHooks: FetchQueueHooks<DerivationRefusal> = {
  onCasesChanged,
  onTeamHistoryChanged,
  onHistoryStored,
};
