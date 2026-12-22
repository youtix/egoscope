// The calendar derivation task (module map §1.9, §1.10 and §4 `calendar-derivation`; CL-TAX-19,
// TRV-30): the handler that runs the pending derivation requests, and the derivation reactions
// that it passes to `processDerivations`.
import { processDerivations } from '@/lib/calendar-events';
import { isLotActive } from '@/lib/navigation';
import { ok } from '@/lib/result';

import type { DerivationReactions } from '@/lib/calendar-events';
import type { Lot } from '@/lib/env';
import type { ChunkOutcome, TaskContext } from '@/lib/scheduler';

const LOT_2: Lot = 2;

// The derivation keeps its place on the request's row (its lease and its progress cursor) and
// never reads the scheduler's cursor: this one only tells the scheduler that the run goes on.
const CONTINUES = 'request';
const MORE: ChunkOutcome = { kind: 'more', cursor: CONTINUES };
const SUCCEEDED: ChunkOutcome = { kind: 'done', result: 'succeeded' };
const FAILED: ChunkOutcome = { kind: 'done', result: 'failed' };

// The derivation reactions of module map 1.10: one slot per Lot 2 module, which the task that
// module names fills with one import and one entry, with its test, in this order.
//
// - `notifications` (`onCalendarEventDropped`): the unsent messages that name the discarded
//   event are discarded as moot and its message-event rows deleted; never `discardPendingFor`.
// - `alerts` (`onCalendarEventDropped`): no `alert_sheet_updated` fact when `followsOwnerChange`
//   is true (CL-TEL-21).
// - `tracking` (`eraseEventData`).
const LOT_2_REACTIONS: readonly DerivationReactions[] = [];

/**
 * The derivation reactions of the build (module map 1.10, CL-TEL-21): the Lot 2 ones while
 * Lot 2 is active, none otherwise, so that a Lot 1 build does nothing before a drop.
 */
export function derivationReactions(
  lot2: readonly DerivationReactions[] = LOT_2_REACTIONS,
): readonly DerivationReactions[] {
  return isLotActive(LOT_2) ? lot2 : [];
}

/**
 * The one reaction that `processDerivations` takes (CL-TEL-21, module map 1.10): it calls each
 * reaction in the list's order with the same transaction and drop, stops at the first error
 * and gives it, and gives `ok` once every one succeeded, at once for the empty list.
 */
export function reactInOrder<E>(
  reactions: readonly DerivationReactions<E>[],
): DerivationReactions<E> {
  return async (tx, drop) => {
    for (const react of reactions) {
      // One after the other: the reactions write in the same transaction.
      const result = await react(tx, drop);
      if (!result.ok) {
        return result;
      }
    }
    return ok(undefined);
  };
}

/**
 * Runs the pending calendar derivation requests until the budget ends (CL-TAX-19, TRV-30,
 * module map 1.9, 1.10 and 4): `more` while a request is left, `done` and succeeded when none
 * is due, `done` and failed when a reaction refused, the request then staying leased, so
 * that the task stays due at the lease's end and a later pass takes it again. The counts of
 * the derivation, `waits` and `refusedTexts`, are not stored: a handler has no way to write a
 * run's summary, and the derivation already logs the refused texts.
 */
export async function runCalendarDerivation(context: TaskContext): Promise<ChunkOutcome> {
  const progress = await processDerivations(
    { db: context.db, deadline: context.budget.endsAt, taskRunId: context.runId },
    reactInOrder(derivationReactions()),
  );
  if (!progress.ok) {
    return FAILED;
  }
  return progress.value.kind === 'more' ? MORE : SUCCEEDED;
}
