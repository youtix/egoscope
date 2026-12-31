'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { requireSession } from '@/lib/auth';
import { cancelRequestToDo } from '@/lib/backtests';
import { transaction } from '@/lib/db';
import { reprefilterForPlayer } from '@/lib/detection';
import { isLotActive, paths } from '@/lib/navigation';
import { pause, reactivate, withdraw } from '@/lib/players';
import { mapResult, toActionState } from '@/lib/result';
import { formatCount, sentence } from '@/lib/wording';

import { NO_REASON, REASON_FIELD, STATUS_REASONS } from './status-fields';

import type { StatusState } from './status-fields';
import type { ReadyError, SessionRefusal } from '@/lib/auth';
import type { ArticleStatusRefusal } from '@/lib/collection';
import type { DatabaseError, Transaction } from '@/lib/db';
import type { PlayerDetail, ReactivationRefusal, StatusChange, StatusRefusal } from '@/lib/players';
import type { ChangedElsewhere, FailureMessage, Result } from '@/lib/result';
import type { Route } from 'next';

// The posted reason: one of the closed list, or none (JOU-15, CL-JOU-12).
const POSTED_REASON = z.union([z.literal(NO_REASON), z.enum(STATUS_REASONS)]);

/** Why a change writes nothing: the player's status refuses it, or the re-prefilter after it. */
type ChangeRefusal = ReactivationRefusal | ArticleStatusRefusal;

/** A refusal of a status change, other than a change made elsewhere. */
type Refusal = Exclude<ChangeRefusal, ChangedElsewhere<PlayerDetail>> | DatabaseError;

/** A status change of `playerId` in the caller's transaction, with what the owner confirmed. */
type Change = (
  tx: Transaction,
  playerId: string,
  change: StatusChange,
) => Promise<Result<undefined, ChangeRefusal>>;

/** Sends a device without an open session to the login, or to the choice of its password. */
function refusedSession(refusal: ReadyError | SessionRefusal): never {
  if (refusal.kind === 'log-in' || refusal.kind === 'choose-password') {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- auth writes the target, a login or choose-password address with its query, as a string, which typed routes cannot check, as guardScreen does
    redirect(refusal.redirect as Route);
  }
  throw new Error(`The server cannot check sessions: ${refusal.kind}.`);
}

/** What a refused status change tells the owner, in one sentence (JOU-05, CL-IHM-19). */
function refusalMessage(refusal: Refusal): FailureMessage {
  // The re-prefilter of a reactivation refused, and the change was rolled back with it.
  if (typeof refusal === 'string') {
    return { message: sentence('players.statusNotSaved') };
  }
  switch (refusal.kind) {
    case 'maximum_reached': {
      return {
        message: sentence('players.fullList', { max: formatCount(refusal.maxActive) }),
      };
    }
    case 'transition_not_allowed': {
      return { message: sentence('players.transitionNotAllowed') };
    }
    case 'no_longer_exists': {
      return { message: sentence('interface.itemNoLongerExists') };
    }
    case 'database-not-configured': {
      return { message: sentence('players.statusNotSaved') };
    }
  }
}

/** The change that the form posts: the version it showed, and the reason, if one was chosen. */
function postedChange(previous: StatusState, formData: FormData): StatusChange {
  const reason = POSTED_REASON.parse(formData.get(REASON_FIELD));
  return {
    expectedVersion: previous.version,
    ...(reason !== NO_REASON && { reason }),
  };
}

/**
 * Withdraws `playerId` in `tx`, then cancels his request to do with the reason "player
 * withdrawn" (module map section 1.7, BKT-14): a refused withdrawal cancels nothing.
 */
async function withdrawAndCancel(
  tx: Transaction,
  playerId: string,
  change: StatusChange,
): Promise<Result<undefined, StatusRefusal>> {
  const withdrawn = await withdraw(tx, playerId, change);
  if (withdrawn.ok) {
    await cancelRequestToDo(tx, playerId, 'player_withdrawn');
  }
  return withdrawn;
}

/**
 * Reactivates `playerId` in `tx`, then, while Lot 2 is active, reads the recent kept
 * articles again for him (module map section 1.7, DET-07, JOU-20): a refused reactivation
 * reads nothing, and a refused re-prefilter is rolled back with the reactivation.
 */
async function reactivateAndReprefilter(
  tx: Transaction,
  playerId: string,
  change: StatusChange,
): Promise<Result<undefined, ChangeRefusal>> {
  const reactivated = await reactivate(tx, playerId, change);
  return reactivated.ok && isLotActive(2)
    ? mapResult(await reprefilterForPlayer(tx, playerId), () => undefined)
    : reactivated;
}

/**
 * Checks the session, then makes `change` of `playerId` in one transaction, committed
 * only when it succeeds, and refreshes the page, which then shows his new status; a
 * refused change answers why, or the player as he now stands, whose version the next
 * submission sends (CL-IHM-18).
 */
async function changeStatus(
  { playerId, change }: Readonly<{ playerId: string; change: Change }>,
  previous: StatusState,
  formData: FormData,
): Promise<StatusState> {
  const session = await requireSession(paths.player(playerId));
  if (!session.ok) {
    refusedSession(session.error);
  }
  const posted = postedChange(previous, formData);
  const result = await transaction(async (tx) => change(tx, playerId, posted));
  if (result.ok) {
    refresh();
  }
  const state = toActionState<undefined, Refusal, PlayerDetail>(result, {
    succeeded: sentence('players.statusChangeDone'),
    changedElsewhere: sentence('interface.changedElsewhereMessage'),
    failed: refusalMessage,
  });
  return {
    ...state,
    version: state.status === 'changed_elsewhere' ? state.current.rowVersion : previous.version,
  };
}

/**
 * Pauses the active player `playerId` (JOU-15, JOU-17, JOU-27) through `players.pause`,
 * with the optional reason that the form posts (CL-JOU-12) and the version it showed
 * (CL-IHM-18), once the session is checked.
 */
export async function pausePlayerAction(
  playerId: string,
  previous: StatusState,
  formData: FormData,
): Promise<StatusState> {
  return changeStatus({ playerId, change: pause }, previous, formData);
}

/**
 * Withdraws the active or paused player `playerId` (JOU-19, JOU-27, BKT-14), the composed
 * action of module map section 1.7: `players.withdraw`, then
 * `backtests.cancelRequestToDo(player, "player_withdrawn")`, in one transaction, so that
 * a refused withdrawal cancels nothing and his request to do stays. With the optional
 * reason that the form posts (CL-JOU-12) and the version it showed (CL-IHM-18), once the
 * session is checked.
 */
export async function withdrawPlayerAction(
  playerId: string,
  previous: StatusState,
  formData: FormData,
): Promise<StatusState> {
  return changeStatus({ playerId, change: withdrawAndCancel }, previous, formData);
}

/**
 * Reactivates the paused or withdrawn player `playerId` (JOU-15, JOU-20, JOU-27, DET-07), the
 * composed action of module map section 1.7: `players.reactivate`, refused beyond the maximum
 * with its ways out (JOU-05), then, while Lot 2 is active, `detection.reprefilterForPlayer`,
 * in one transaction, so that a refusal of either changes nothing. With the optional reason
 * that the form posts (CL-JOU-12) and the version it showed (CL-IHM-18), once the session is
 * checked. No derivation request (CL-TAX-19).
 */
export async function reactivatePlayerAction(
  playerId: string,
  previous: StatusState,
  formData: FormData,
): Promise<StatusState> {
  return changeStatus({ playerId, change: reactivateAndReprefilter }, previous, formData);
}
