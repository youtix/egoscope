// Whether a message whose turn has come may leave now, judged again just before it is sent
// (TEL-20, TEL-21, CL-TEL-22, notifications domain model §2.2): its urgency at the instant of
// the send, and its deferral to the end of the quiet hours. Nothing here reads a clock: the
// caller gives the instant. Internal to the module.

import { and, eq, ne, or } from 'drizzle-orm';

import {
  alertSheets,
  alertSheetUpdates,
  notificationMessageFacts,
  notificationMessages,
} from '@/lib/db';
import { record } from '@/lib/journal';
import { getParams } from '@/lib/params';

import { categoryOf } from './linking';
import { isUrgent, releaseAt } from './restraint';

import type { Reader } from './compose-reads';
import type { NotificationMessageRow } from './types';
import type { Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

/** What these judgments take of the message whose row the caller holds. */
type HeldMessage = Pick<NotificationMessageRow, 'id' | 'kind' | 'capDay'>;

/** The instant of the send, and the tip-off of the message's game, undefined without one. */
type SendInstant = Readonly<{ at: EpochMs; tipOff: EpochMs | undefined }>;

/** Whether a message is urgent at its send, and the instant it waits for, null when it leaves. */
type QuietJudgment = Readonly<{ isUrgent: boolean; untilAt: EpochMs | null }>;

// The kinds that never wait for the end of the quiet hours (TEL-16, CL-TEL-07): the cap message
// leaves when the message it replaces would have left, and no quiet-hours digest has its line.
const NEVER_WAITING: ReadonlySet<HeldMessage['kind']> = new Set([
  'link_confirmation',
  'daily_cap_reached',
]);

/**
 * Says whether the message `messageId` is about a late sheet (TEL-21, CL-TEL-13): the sheet of
 * its alert, or the sheet of the update entry of its alert update, since the fact of an update
 * names no sheet. A message about no sheet is not late.
 */
export async function isSheetLate(db: Reader, messageId: number): Promise<boolean> {
  const { alertSheetId, alertSheetUpdateId } = notificationMessageFacts;
  const ofFact = eq(alertSheets.id, alertSheetId);
  const ofEntry = eq(alertSheets.id, alertSheetUpdates.alertSheetId);
  const rows = await db
    .select({ isLate: alertSheets.isLate })
    .from(notificationMessageFacts)
    .leftJoin(alertSheetUpdates, eq(alertSheetUpdates.id, alertSheetUpdateId))
    .innerJoin(alertSheets, or(ofFact, ofEntry))
    .where(eq(notificationMessageFacts.messageId, messageId));
  return rows.some(({ isLate }) => isLate);
}

/**
 * Judges the message at the instant `at` of its send, `tipOff` the start of its game (TEL-20,
 * TEL-21, CL-TEL-22): whether it is urgent then, its stored mark never read, and the end of the
 * quiet hours it waits for when it is not urgent and `at` falls in them, else null. The link
 * confirmation and the cap message never wait (CL-TEL-07). Writes nothing.
 */
export async function judgeQuietHours(
  tx: Transaction,
  message: HeldMessage,
  { at, tipOff }: SendInstant,
): Promise<QuietJudgment> {
  const params = await getParams(tx);
  const context = {
    at,
    quietHours: params.get('notifications.quietHours'),
    zone: params.get('display.timeZone'),
    urgentException: params.get('notifications.urgentException'),
  };
  const isLate = await isSheetLate(tx, message.id);
  const isUrgentNow = isUrgent({ kind: message.kind, tipOff, isLate }, context);
  const release = releaseAt(at, context.quietHours, context.zone);
  const isWaiting = !isUrgentNow && !NEVER_WAITING.has(message.kind) && release > at;
  return { isUrgent: isUrgentNow, untilAt: isWaiting ? release : null };
}

/**
 * Says whether a quiet-hours digest other than `digestId`, whatever its status, is planned at
 * `untilAt`, which `notification_messages_quiet_uq` gives to one digest only.
 */
async function isEndTaken(tx: Transaction, digestId: number, untilAt: EpochMs): Promise<boolean> {
  const { id, kind, scheduledSendAt } = notificationMessages;
  const sameEnd = eq(scheduledSendAt, new Date(untilAt));
  const holders = await tx
    .select({ id })
    .from(notificationMessages)
    .where(and(eq(kind, 'quiet_hours_digest'), sameEnd, ne(id, digestId)));
  return holders.length > 0;
}

/**
 * Defers the message to `untilAt`, the end of the quiet hours (TEL-20): `deferred`, planned
 * then and no longer urgent, so that the digest of that end may hold it, with a journal entry
 * when its kind has a category. A quiet-hours digest whose end already has another digest is
 * left alone, unchanged: it stays due, and leaves once the quiet hours have ended. The caller
 * holds the message's row.
 */
export async function deferMessage(
  tx: Transaction,
  { id, kind }: HeldMessage,
  untilAt: EpochMs,
): Promise<'deferred' | 'left_alone'> {
  if (kind === 'quiet_hours_digest' && (await isEndTaken(tx, id, untilAt))) {
    return 'left_alone';
  }
  const set = { status: 'deferred', scheduledSendAt: new Date(untilAt), isUrgent: false } as const;
  await tx.update(notificationMessages).set(set).where(eq(notificationMessages.id, id));
  const category = categoryOf(kind);
  if (category !== undefined) {
    const entry = { notificationMessageId: id, params: { category, untilAt } };
    await record(tx, { messageKey: 'telegram_message_deferred', ...entry });
  }
  return 'deferred';
}
