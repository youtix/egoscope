// When the notifications next have work (module map §1.9, TRV-25): the earliest instant at which
// the dispatch can make progress, for the wake plan. Work that cannot progress gives none.

import { eq, inArray, sql } from 'drizzle-orm';

import { notificationMessages, telegramLinks } from '@/lib/db';
import { pending } from '@/lib/outbox';
import { getParams } from '@/lib/params';
import { toEpochMs } from '@/lib/time';

import { nextReminderAt } from './reminders';
import { catchUpDueAt, nextAttempt } from './restraint';

import type { Database } from '@/lib/db';
import type { ParamReader } from '@/lib/params';
import type { EpochMs } from '@/lib/time';

type Unsent = Awaited<ReturnType<typeof unsentMessages>>[number];
type Link = Readonly<{ lastSuccessAt: EpochMs | undefined }>;

const instant = (at: Date): EpochMs => toEpochMs(at.getTime());
const instantOrNone = (at: Date | null): EpochMs | undefined =>
  at === null ? undefined : instant(at);

/** The messages not yet sent, each with the instant it is planned for: scheduled, or created. */
async function unsentMessages(db: Database) {
  const { kind, status, createdAt, scheduledSendAt, attemptCount, lastFailureAt } =
    notificationMessages;
  const plannedAt = sql`coalesce(${scheduledSendAt}, ${createdAt})`.mapWith(createdAt);
  return db
    .select({ kind, status, createdAt, plannedAt, attemptCount, lastFailureAt })
    .from(notificationMessages)
    .where(inArray(status, ['to_send', 'deferred', 'failed']));
}

/** The linked chat's last successful send, null while no chat is linked (TEL-30). */
async function linkedChat(db: Database): Promise<Link | null> {
  const { status, lastSuccessfulSendAt } = telegramLinks;
  const rows = await db
    .select({ lastSuccessfulSendAt })
    .from(telegramLinks)
    .where(eq(status, 'linked'));
  const links = rows.map((row) => ({ lastSuccessAt: instantOrNone(row.lastSuccessfulSendAt) }));
  return links[0] ?? null;
}

/**
 * When a message to send next leaves (TEL-22, CL-TEL-12): at its planned instant, and after a
 * temporary failure not before the next interval of `notifications.retryIntervalsMinutes`.
 */
function sendDueAt(message: Unsent, retryIntervalsMinutes: readonly number[]): EpochMs {
  const planned = instant(message.plannedAt);
  if (message.lastFailureAt === null) {
    return planned;
  }
  const failure = {
    failedAt: instant(message.lastFailureAt),
    failureCount: message.attemptCount,
    retryAfterMs: undefined,
  };
  const next = nextAttempt(failure, retryIntervalsMinutes);
  return next.kind === 'retry' ? toEpochMs(Math.max(planned, next.at)) : planned;
}

/**
 * The instants of the sending while a chat is linked (TEL-22, CL-TEL-12): each message to send
 * that is no catch-up, the pending catch-up, or the catch-up that a failed message calls for.
 */
function sendingInstants(
  unsent: readonly Unsent[],
  link: Link,
  { params, at }: Readonly<{ params: ParamReader; at: EpochMs }>,
): readonly EpochMs[] {
  const context = {
    now: at,
    catchUpIntervalMinutes: params.get('notifications.catchUpIntervalMinutes'),
    quietHours: params.get('notifications.quietHours'),
    zone: params.get('display.timeZone'),
  };
  const catchUp = (createdAt: EpochMs, lastFailureAt: EpochMs | undefined) =>
    catchUpDueAt({ createdAt, lastFailureAt, lastSuccessAt: link.lastSuccessAt }, context);
  const catchUps = unsent.filter(({ kind }) => kind === 'catch_up');
  const toSend = unsent.filter(({ kind, status }) => kind !== 'catch_up' && status === 'to_send');
  const hasFailed = unsent.some(({ status }) => status === 'failed');
  const intervals = params.get('notifications.retryIntervalsMinutes');
  return [
    ...toSend.map((message) => sendDueAt(message, intervals)),
    ...catchUps.map((message) =>
      catchUp(instant(message.createdAt), instantOrNone(message.lastFailureAt)),
    ),
    ...(hasFailed && catchUps.length === 0 ? [catchUp(at, undefined)] : []),
  ];
}

/**
 * The earliest instant at which the notifications have work at `at` (module map §1.9, TEL-17
 * to TEL-22, CL-TEL-12): a pending outbox fact, consumed even while no chat is linked (TEL-28);
 * a deferred message at the end of its quiet hours; while a chat is linked, a message to send
 * at its instant or its next retry, the pending catch-up, or the catch-up that a failed message
 * calls for; a reminder that falls due. Null when there is none: a failed message while no chat
 * is linked gives no instant, since nothing can be sent.
 */
export async function nextDueAt(db: Database, at: EpochMs): Promise<EpochMs | null> {
  const facts = await pending(db);
  const unsent = await unsentMessages(db);
  const link = await linkedChat(db);
  const params = await getParams(db);
  const deferred = unsent.filter(
    ({ kind, status }) => status === 'deferred' && kind !== 'catch_up',
  );
  const reminder = await nextReminderAt(db, at);
  const instants = [
    ...facts.map(({ createdAt }) => createdAt),
    ...deferred.map(({ plannedAt }) => instant(plannedAt)),
    ...(link === null ? [] : sendingInstants(unsent, link, { params, at })),
    ...(reminder === null ? [] : [reminder]),
  ];
  return instants.length === 0 ? null : toEpochMs(Math.min(...instants));
}
