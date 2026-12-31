// The erasure of one event with a withdrawal's scope, in its caller's transaction
// (sensitive-data.md section 2.1, steps 4 to 12): the fingerprint of a withdrawal, the event
// erasers of the module map's list (section 1.10), the Lot 1 erasers in the section's order,
// then what each variant records once the event is gone.
import 'server-only';

import { eq } from 'drizzle-orm';

import { requestsOfPlayer } from '@/lib/backtests';
import { events } from '@/lib/db';
import { discardDraftsOfRequests } from '@/lib/drafts';
import {
  eraseEvent,
  fingerprintSubjectOf,
  incrementWithdrawnEventCount,
  recordFingerprint,
} from '@/lib/events';
import { eraseEventData as eraseImportData } from '@/lib/imports';
import { eraseDetailsAbout, record } from '@/lib/journal';
import { err, ok } from '@/lib/result';
import {
  eraseEventData as eraseCaseData,
  requestFullRecalculation,
  requestRecalculation,
} from '@/lib/sensitivity';

import type { NoLongerExists, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';

/**
 * The refusal of the notifications eraser: a sent message about the event that is not
 * among the identifiers that its caller's committed Telegram step read. The caller rolls
 * its whole transaction back and starts again at that step, which reads it (CL-TEL-09).
 */
export type UnreadSentMessage = Readonly<{ kind: 'unread_sent_message' }>;

/**
 * An entry of the event erasers list (module map section 1.10): a Lot 2 module's sub-step
 * of the erasure of event `eventId`, in the erasure's transaction `tx`, before any Lot 1
 * row goes (sensitive-data.md section 2.1, step 5; CL-DSN-16). `sentMessageIds` are the
 * identifiers of the `notification_messages` rows that the caller's committed Telegram
 * step read, which only the notifications entry compares with the sent messages about the
 * event, refusing when one is not among them; a restore's re-application, which runs no
 * such step, passes null, and the entry then makes no comparison (CL-TEL-09, CL-TRV-06).
 */
export type EventEraser = (
  tx: Transaction,
  eventId: number,
  sentMessageIds: readonly number[] | null,
) => Promise<Result<undefined, UnreadSentMessage>>;

/**
 * The variants of sensitive-data.md section 2.1 that `eraseEventWithScope` runs for its
 * callers: a player-data deletion, an erasure by requalification or split, each with the
 * identifiers of the sent messages that its caller's committed Telegram step read, and a
 * restore's re-application, which has none (CL-TEL-09, CL-TRV-06).
 */
export type ScopeVariant =
  | Readonly<{
      kind: 'player_deletion' | 'requalification_erasure' | 'split_erasure';
      sentMessageIds: readonly number[];
    }>
  | Readonly<{ kind: 'restore_reapplication' }>;

/** A withdrawal, the one variant that records a fingerprint (ADR 0017). */
type WithdrawalVariant = Readonly<{ kind: 'withdrawal'; sentMessageIds: readonly number[] }>;

/** What an erasure with a withdrawal's scope runs: its variant and the event erasers list. */
export type ScopeRun = Readonly<{
  variant: ScopeVariant | WithdrawalVariant;
  erasers: readonly EventEraser[];
}>;

/** Why an erasure with a withdrawal's scope erased nothing: its event is gone, or an eraser refused. */
export type ScopeRefusal = NoLongerExists | UnreadSentMessage;

type EventRow = typeof events.$inferSelect;

type FollowUp = (tx: Transaction, event: EventRow) => Promise<void>;

const NO_LONGER_EXISTS: NoLongerExists = { kind: 'no_longer_exists' };

/**
 * The last steps of a withdrawal (sensitive-data.md section 2.1, steps 10 to 12): the
 * counter, the journal entry "an event was withdrawn" with no player, type or date, and
 * the full recalculation with the cause `recalculation` (DSN-29, CL-TRV-10, CL-SEN-18).
 */
async function closeWithdrawal(tx: Transaction): Promise<void> {
  await incrementWithdrawnEventCount(tx, 1);
  await record(tx, { messageKey: 'event_withdrawn' });
  await requestFullRecalculation(tx, 'recalculation');
}

/**
 * The job of the cases of the erased event's player and type, which replaces no version,
 * after an erasure by requalification or split (step 12; SEN-34, CL-SEN-17, CL-TAX-09).
 */
async function recalculateItsCases(tx: Transaction, event: EventRow): Promise<void> {
  await requestRecalculation(
    tx,
    {
      kind: 'event_or_case_change',
      playerIds: [event.playerId],
      eventTypeIds: [event.eventTypeId],
    },
    'event_corrected_or_removed',
  );
}

/** A player-data deletion counts each of his events (DSN-29, CL-DSN-04). */
async function countErased(tx: Transaction): Promise<void> {
  await incrementWithdrawnEventCount(tx, 1);
}

// What each variant records once its event is erased (sensitive-data.md section 2.1): a
// player-data deletion leaves its job to the deletion, and a restore's re-application,
// which has no entry, records nothing, since a full recalculation follows each (section
// 2.2, CL-TRV-06).
const AFTER_ERASURE: ReadonlyMap<ScopeRun['variant']['kind'], FollowUp> = new Map<
  ScopeRun['variant']['kind'],
  FollowUp
>([
  ['withdrawal', closeWithdrawal],
  ['player_deletion', countErased],
  ['requalification_erasure', recalculateItsCases],
  ['split_erasure', recalculateItsCases],
]);

/**
 * The event row of `eventId`, locked before any other row of the erasure, the case row
 * after it (sensitive-data.md section 2.1, lock order), or undefined when it is gone. The
 * player's row comes before both, and `eraseWithScope` says who holds it.
 */
async function lockedEvent(tx: Transaction, eventId: number): Promise<EventRow | undefined> {
  const [row] = await tx.select().from(events).where(eq(events.id, eventId)).for('update');
  return row;
}

/**
 * Steps 5 to 9 on the locked `event`: the event erasers, which may refuse, then the import
 * trace and the import drafts of every request of its player, the journal's references,
 * the event row and, last, its case, whose rebuild needs the event gone.
 */
async function eraseLockedEvent(
  tx: Transaction,
  event: EventRow,
  { variant, erasers }: ScopeRun,
): Promise<Result<undefined, UnreadSentMessage>> {
  const sentMessageIds = 'sentMessageIds' in variant ? variant.sentMessageIds : null;
  for (const eraser of erasers) {
    const erased = await eraser(tx, event.id, sentMessageIds);
    if (!erased.ok) {
      return erased;
    }
  }
  await eraseImportData(tx, event.id);
  const requests = await requestsOfPlayer(tx, event.playerId);
  await discardDraftsOfRequests(
    tx,
    requests.map(({ id }) => id),
  );
  await eraseDetailsAbout(tx, { playerEventId: event.id });
  // The row is locked, so `eraseEvent` finds it, and its case is the one read with it: a row
  // gone by now was deleted by an eraser of the list, a bug that rolls the transaction back.
  const erasedRow = await eraseEvent(tx, event.id, { kind: variant.kind });
  if (!erasedRow.ok) {
    throw new Error(`An event eraser deleted the row of event ${String(event.id)}.`);
  }
  await eraseCaseData(tx, event.caseId, variant.kind);
  return ok(undefined);
}

/**
 * Erases the event `eventId` and every trace of it with a withdrawal's scope, in the
 * caller's transaction `tx`, as `run.variant` says (DSN-26, DSN-27, CL-DSN-16;
 * sensitive-data.md section 2.1): locks the event row, or refuses before any write when it
 * is gone; records its fingerprint for a withdrawal alone (ADR 0017); runs the event
 * erasers of `run.erasers`, a refusal leaving the caller to roll `tx` back; then deletes
 * the import trace rows that designate it (IMP-37), the server copies of the import drafts
 * of every backtest request of its player, whatever its status, with no journal entry
 * (CL-DSN-22), its journal references (CL-TRV-10), its row with its sources, context and
 * corrections, and its case, or rebuilds a case that keeps other events (CL-SUI-17); then
 * records what the variant asks: for a withdrawal, the counter, the journal entry and the
 * full recalculation; for a player-data deletion, the counter; for a requalification or
 * split erasure, the job of the cases of its player and type, its tally exit `erased`
 * being written with its row (CL-TAX-09); nothing more for a restore's re-application.
 *
 * The caller holds the row of the event's player, except the re-application of the
 * withdrawals after a restore, which runs alone and locks only the event rows first. The
 * event's row is locked next, then its case's. The function takes no lock on the player.
 */
export async function eraseWithScope(
  tx: Transaction,
  eventId: number,
  run: ScopeRun,
): Promise<Result<undefined, ScopeRefusal>> {
  const event = await lockedEvent(tx, eventId);
  if (event === undefined) {
    return err(NO_LONGER_EXISTS);
  }
  if (run.variant.kind === 'withdrawal') {
    await recordFingerprint(tx, fingerprintSubjectOf(event));
  }
  const erased = await eraseLockedEvent(tx, event, run);
  if (!erased.ok) {
    return erased;
  }
  await AFTER_ERASURE.get(run.variant.kind)?.(tx, event);
  return ok(undefined);
}
