// The references of the Telegram messages to events and cases, kept true when an event
// joins a sheet, when two detected events merge and when a regrouping empties a case
// (notifications domain model §1.4, §1.5 and §1.8, CL-TEL-31); the calendar drop is in
// calendar-drop.ts. Each operation runs in its caller's transaction and asks Telegram
// nothing.

import { and, asc, eq, inArray, ne, or } from 'drizzle-orm';

import {
  alertSheetUpdates,
  events,
  notificationMessageEvents,
  notificationMessageFacts,
  notificationMessages,
} from '@/lib/db';
import { err, ok } from '@/lib/result';

import { discardAsMoot } from './event-messages';

import type { NotificationMessageRow } from './types';
import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { Regrouping } from '@/lib/sensitivity';
import type { CaseId, PlayerEventId } from '@/lib/stats-engine';

/** Why a merge of two events is refused, before anything is written. */
export type MergeRefusal =
  Readonly<{ kind: 'same_event' }> | Readonly<{ kind: 'event_not_found'; eventId: PlayerEventId }>;

type MessageStatus = NotificationMessageRow['status'];
type MessageKind = NotificationMessageRow['kind'];

// The statuses of a message that may still go out (domain model §2.2).
const PENDING: ReadonlySet<MessageStatus> = new Set(['to_send', 'deferred', 'failed']);
const PENDING_LIST = [...PENDING];
const DIGEST_KINDS: MessageKind[] = ['pass_digest', 'quiet_hours_digest'];
const CATCH_UP = 'catch_up';
const RESULT = 'tracked_game_result';

const facts = notificationMessageFacts;
const messages = notificationMessages;
const eventRows = notificationMessageEvents;

/**
 * Locks the messages that may name the sheet `sheetId`, FOR UPDATE in ascending id: its
 * alert and alert updates, the digests that grouped one of them, and the pending
 * catch-up (CL-TEL-31, CL-TEL-12).
 */
async function lockSheetMessages(tx: Transaction, sheetId: number) {
  const ofSheet = tx
    .select({ id: facts.messageId })
    .from(facts)
    .leftJoin(alertSheetUpdates, eq(alertSheetUpdates.id, facts.alertSheetUpdateId))
    .where(or(eq(facts.alertSheetId, sheetId), eq(alertSheetUpdates.alertSheetId, sheetId)));
  const grouping = tx
    .select({ id: messages.groupedIntoMessageId })
    .from(messages)
    .where(inArray(messages.id, ofSheet));
  const ofDigestKind = inArray(messages.kind, DIGEST_KINDS);
  const pendingCatchUp = and(eq(messages.kind, CATCH_UP), inArray(messages.status, PENDING_LIST));
  const ofSheetMessage = or(
    inArray(messages.id, ofSheet),
    and(ofDigestKind, inArray(messages.id, grouping)),
  );
  return tx
    .select({ id: messages.id, kind: messages.kind, status: messages.status })
    .from(messages)
    .where(or(ofSheetMessage, pendingCatchUp))
    .orderBy(asc(messages.id))
    .for('update');
}

/**
 * Adds the event `eventId`, which joins the existing sheet `sheetId`, to the event rows of
 * that sheet's pending messages, in the joining's transaction: its alert, its alert
 * updates, the digest that grouped one of them, and the catch-up when one of these failed.
 * A grouped, sent or discarded message gets no row, and a row that exists is kept, so a
 * second call adds nothing (TEL-06, notifications domain model §1.5, CL-TEL-12, CL-TEL-31).
 */
export async function addEventToPendingMessages(
  tx: Transaction,
  sheetId: number,
  eventId: PlayerEventId,
): Promise<void> {
  const locked = await lockSheetMessages(tx, sheetId);
  const pending = locked.filter(({ status }) => PENDING.has(status));
  const named = pending.filter(({ kind }) => kind !== CATCH_UP);
  const hasFailed = named.some(({ status }) => status === 'failed');
  const tied = pending.filter(({ kind }) => kind !== CATCH_UP || hasFailed);
  if (tied.length === 0) {
    return;
  }
  await tx
    .insert(eventRows)
    .values(tied.map(({ id }) => ({ messageId: id, playerEventId: eventId })))
    .onConflictDoNothing({ target: [eventRows.messageId, eventRows.playerEventId] });
}

/**
 * Moves the result fact of the case `fromCaseId` to the case `intoCaseId` when that one has
 * none, its message keeping its status; otherwise deletes it and discards its message as
 * moot while pending, so that a result is never notified twice (domain model §1.4).
 */
async function moveResultFact(tx: Transaction, fromCaseId: CaseId, intoCaseId: CaseId) {
  const results = await tx
    .select({ id: facts.id, messageId: facts.messageId, caseId: facts.caseId })
    .from(facts)
    .where(and(eq(facts.messageKind, RESULT), inArray(facts.caseId, [fromCaseId, intoCaseId])));
  const moving = results.find(({ caseId }) => caseId === fromCaseId);
  if (moving === undefined) {
    return;
  }
  if (results.some(({ caseId }) => caseId === intoCaseId)) {
    await tx.delete(facts).where(eq(facts.id, moving.id));
    await discardAsMoot(tx, [moving.messageId]);
    return;
  }
  await tx.update(facts).set({ caseId: intoCaseId }).where(eq(facts.id, moving.id));
}

/**
 * The regrouping reaction: before the emptied case is deleted, moves its result fact to the
 * surviving case, or drops it and discards its pending message when that case has one
 * (domain model §1.4, "Case merge", CL-SUI-16). It never fails.
 */
export async function moveCaseReferences(
  tx: Transaction,
  regrouping: Regrouping,
): Promise<Result<undefined, never>> {
  await moveResultFact(tx, regrouping.emptiedCaseId, regrouping.survivingCaseId);
  return ok(undefined);
}

/** The case of each of the two events, or the refusal of a merge that names a missing one. */
async function casesOf(
  tx: Transaction,
  fromEventId: PlayerEventId,
  intoEventId: PlayerEventId,
): Promise<Result<readonly [CaseId | null, CaseId | null], MergeRefusal>> {
  const rows = await tx
    .select({ id: events.id, caseId: events.caseId })
    .from(events)
    .where(inArray(events.id, [fromEventId, intoEventId]));
  const from = rows.find(({ id }) => id === fromEventId);
  if (from === undefined) {
    return err({ kind: 'event_not_found', eventId: fromEventId });
  }
  const into = rows.find(({ id }) => id === intoEventId);
  return into === undefined
    ? err({ kind: 'event_not_found', eventId: intoEventId })
    : ok([from.caseId, into.caseId]);
}

/** Whether the case `caseId` holds an event other than `eventId`. */
async function hasOtherEvent(tx: Transaction, caseId: CaseId, eventId: PlayerEventId) {
  const others = await tx
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.caseId, caseId), ne(events.id, eventId)))
    .limit(1);
  return others.length > 0;
}

/**
 * The merge of the detected event `fromEventId` into `intoEventId`, first in the merge's
 * transaction: each row of the absorbed event is repointed to the kept one, or deleted where
 * its message already names it; when the absorbed event is alone in its case and the kept
 * one is in another, that case's result fact moves into the kept event's case, or goes.
 * The same event twice, or a missing one, is refused before anything is written; sent
 * messages keep their text (domain model §1.8, "Merge", module map §1.7).
 */
export async function moveEventReferences(
  tx: Transaction,
  fromEventId: PlayerEventId,
  intoEventId: PlayerEventId,
): Promise<Result<undefined, MergeRefusal>> {
  if (fromEventId === intoEventId) {
    return err({ kind: 'same_event' });
  }
  const read = await casesOf(tx, fromEventId, intoEventId);
  if (!read.ok) {
    return read;
  }
  const namingKept = tx
    .select({ id: eventRows.messageId })
    .from(eventRows)
    .where(eq(eventRows.playerEventId, intoEventId));
  await tx
    .delete(eventRows)
    .where(and(eq(eventRows.playerEventId, fromEventId), inArray(eventRows.messageId, namingKept)));
  await tx
    .update(eventRows)
    .set({ playerEventId: intoEventId })
    .where(eq(eventRows.playerEventId, fromEventId));
  const [fromCaseId, intoCaseId] = read.value;
  if (fromCaseId === null || intoCaseId === null) {
    return ok(undefined);
  }
  // A kept event in the absorbed event's case is another event of it: nothing moves then.
  if (!(await hasOtherEvent(tx, fromCaseId, fromEventId))) {
    await moveResultFact(tx, fromCaseId, intoCaseId);
  }
  return ok(undefined);
}
