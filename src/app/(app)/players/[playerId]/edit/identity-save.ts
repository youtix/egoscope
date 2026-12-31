import 'server-only';

import { requestDerivation } from '@/lib/calendar-events';
import { reprefilterForVariant } from '@/lib/detection';
import { isLotActive } from '@/lib/navigation';
import { enterTeamChange, updateIdentity } from '@/lib/players';
import { ok } from '@/lib/result';

import type { IdentityInput, StateInput } from './schema';
import type { DerivationRefusal, FullCause } from '@/lib/calendar-events';
import type { ArticleStatusRefusal } from '@/lib/collection';
import type { Transaction } from '@/lib/db';
import type { IdentityRefusal, SharedVariant } from '@/lib/players';
import type { Result } from '@/lib/result';

/** What a committed save tells the action: the names he shares, and whether it recorded a derivation request. */
export type Saved = Readonly<{
  sharedVariants: readonly SharedVariant[];
  derivationRequested: boolean;
}>;

/** Why the save of an identity is refused, as the operation that refused it says it. */
export type SaveInRefusal = IdentityRefusal | DerivationRefusal | ArticleStatusRefusal;

/** Records a full calendar derivation of `playerId` for each of `causes`, in `tx` (CL-TAX-19). */
async function requestFullDerivations(
  tx: Transaction,
  playerId: string,
  causes: readonly FullCause[],
): Promise<Result<undefined, DerivationRefusal>> {
  for (const cause of causes) {
    const requested = await requestDerivation(tx, { kind: 'full', player: playerId, cause });
    if (!requested.ok) {
      return requested;
    }
  }
  return ok(undefined);
}

/**
 * Enters the team chosen when it is not the one that the form showed (CL-JOU-03, CL-JOU-20),
 * "Without team" being a release: whether a team change was entered. A team that is his
 * already, which another save gave him, enters nothing and is no refusal.
 */
async function hasEnteredTeam(
  tx: Transaction,
  target: StateInput,
  teamId: number | null,
): Promise<boolean> {
  if (teamId === target.shown.teamId) {
    return false;
  }
  const entered = await enterTeamChange(tx, target.playerId, teamId);
  return entered.ok;
}

/**
 * While Lot 2 is active, reads the recent kept articles again for `playerId` under each of
 * `addedVariants`, the names that were not his before (DET-07, JOU-09).
 */
async function reprefilterAddedVariants(
  tx: Transaction,
  playerId: string,
  addedVariants: readonly string[],
): Promise<Result<undefined, ArticleStatusRefusal>> {
  if (!isLotActive(2)) {
    return ok(undefined);
  }
  for (const variant of addedVariants) {
    const reprefiltered = await reprefilterForVariant(tx, playerId, variant);
    if (!reprefiltered.ok) {
      return reprefiltered;
    }
  }
  return ok(undefined);
}

/**
 * The save of module map section 1.7, "Edit a player's identity", in the transaction `tx`
 * (JOU-12, CL-JOU-03, CL-TAX-19): the identity, then the entry of another team chosen, then a
 * full derivation with the cause `birthday_changed` when the birthday changed and one with
 * the cause `team_change_entered` when a team change was entered, which joins the pending
 * request of the first. The map requests the birthday's derivation before the team entry;
 * the table holds the same one pending request either way. Last, while Lot 2 is active, the
 * re-prefilter of each name that was not his before (DET-07, JOU-09), after the team entry,
 * since the matcher reads his current team as a clue for an ambiguous or shared name (DET-04).
 * A refusal comes back as it was given, and the caller must return it, so that the
 * transaction rolls back whole.
 */
export async function saveIn(
  tx: Transaction,
  target: StateInput,
  input: IdentityInput,
): Promise<Result<Saved, SaveInRefusal>> {
  const { displayName, variants, birthday, teamId } = input;
  const updated = await updateIdentity(tx, target.playerId, {
    displayName,
    variants,
    birthday,
    expectedVersion: target.shown.version,
  });
  if (!updated.ok) {
    return updated;
  }
  const { birthdayChanged, addedVariants, sharedVariants } = updated.value;
  const isTeamEntered = await hasEnteredTeam(tx, target, teamId);
  const causes: readonly FullCause[] = [
    ...(birthdayChanged ? (['birthday_changed'] as const) : []),
    ...(isTeamEntered ? (['team_change_entered'] as const) : []),
  ];
  const requested = await requestFullDerivations(tx, target.playerId, causes);
  if (!requested.ok) {
    return requested;
  }
  const reprefiltered = await reprefilterAddedVariants(tx, target.playerId, addedVariants);
  return reprefiltered.ok
    ? ok({ sharedVariants, derivationRequested: causes.length > 0 })
    : reprefiltered;
}
