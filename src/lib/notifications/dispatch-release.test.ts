import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import {
  createTestDatabase,
  journalEntries,
  notificationMessageEvents,
  notificationMessages,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertDetectedEvent,
  insertEventType,
  insertMessageEvent,
  insertNotificationMessage,
  insertPlayer,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { releaseDeferred } from './dispatch-release';

import type { Database, Transaction } from '@/lib/db';

// Three ends of the quiet hours, 08:00 in Paris, and an instant of the first night.
const NIGHT = toEpochMs(Date.UTC(2026, 10, 20, 23));
const END = toEpochMs(Date.UTC(2026, 10, 21, 7));
const NEXT_END = toEpochMs(Date.UTC(2026, 10, 22, 7));
const THIRD_END = toEpochMs(Date.UTC(2026, 10, 23, 7));

type Statement = Readonly<{ query: string; params: readonly unknown[] }>;

/**
 * Notes every statement that `tx` sends from now on, as its query logger receives it. `before`
 * is called with each statement first, so that what it sends is noted ahead of that statement.
 */
function recordStatements(
  tx: Transaction,
  statements: Statement[],
  before: (query: string) => void = () => undefined,
): void {
  Object.assign(tx._.session, {
    logger: {
      logQuery: (query: string, params: readonly unknown[]) => {
        before(query);
        statements.push({ query, params });
      },
    },
  });
}

const placeholders = (count: number, from: number) =>
  Array.from({ length: count }, (_, index) => `$${String(from + index)}`).join(', ');

// The messages due at an instant: those deferred, but the catch-up, whose end has come.
const DUE =
  '"notification_messages"."status" = $1 and "notification_messages"."kind" <> $2 and "notification_messages"."scheduled_send_at" <= $3';
const dueParams = (at: number) => ['deferred', 'catch_up', new Date(at).toISOString()];

/** The read of the messages due at `at`, which locks nothing. */
const dueRead = (at: number): Statement => ({
  query: `select "id" from "notification_messages" where (${DUE}) order by "notification_messages"."id" asc`,
  params: dueParams(at),
});

/** The lock of the event rows of the messages `ids`. */
const eventRowsLock = (ids: readonly number[]): Statement => ({
  query: `select "id" from "notification_message_events" where "notification_message_events"."message_id" in (${placeholders(ids.length, 1)}) order by "notification_message_events"."id" asc for update`,
  params: ids,
});

/** The lock of the messages `ids` still due at `at`. */
const messagesLock = (at: number, ids: readonly number[]): Statement => ({
  query: `select "id", "kind", "is_urgent", "scheduled_send_at" from "notification_messages" where ((${DUE}) and "notification_messages"."id" in (${placeholders(ids.length, 4)})) order by "notification_messages"."id" asc for update`,
  params: [...dueParams(at), ...ids],
});

describe('the end of the quiet hours', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  type Kind = (typeof notificationMessages.$inferSelect)['kind'];
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    onTestFinished(installFakeClock(fixedClock(NIGHT)));
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A message of `kind` deferred to `end`, naming the events `eventIds`. */
  async function deferred(kind: Kind, end: number, eventIds: readonly number[] = []) {
    const overrides = { kind, status: 'deferred', scheduledSendAt: new Date(end) } as const;
    const message = await insertNotificationMessage(db, { overrides });
    for (const playerEventId of eventIds) {
      await insertMessageEvent(db, { messageId: message.id, playerEventId });
    }
    return message.id;
  }
  const release = async (at: number) =>
    db.transaction(async (tx) => releaseDeferred(tx, toEpochMs(at)));
  /** Releases at `at`, and gives every statement sent. */
  async function releaseStatements(at: number): Promise<readonly Statement[]> {
    const statements: Statement[] = [];
    await db.transaction(async (tx) => {
      recordStatements(tx, statements);
      await releaseDeferred(tx, toEpochMs(at));
    });
    return statements;
  }
  const rows = async () =>
    db
      .select({
        id: notificationMessages.id,
        kind: notificationMessages.kind,
        status: notificationMessages.status,
        into: notificationMessages.groupedIntoMessageId,
        scheduledSendAt: notificationMessages.scheduledSendAt,
      })
      .from(notificationMessages)
      .orderBy(asc(notificationMessages.id));

  it('[TEL-20] [CA-TEL-09] [CL-TEL-31] groups at the end of the quiet hours what waited for it into one digest, which names each of their events once, with a journal entry each', async () => {
    await insertEventType(db);
    const { id: playerId } = await insertPlayer(db);
    const playerEvents = await Promise.all(
      [1, 2].map(async () => insertDetectedEvent(db, { playerId })),
    );
    const [first = 0, second = 0] = playerEvents.map(({ id }) => id);
    const ids = [
      await deferred('backtest_request_to_do', END, [first, second]),
      await deferred('new_type_proposal', END),
      await deferred('backtest_request_to_do', END, [second]),
    ];
    const later = await deferred('incident_start', NEXT_END);
    const catchUp = await deferred('catch_up', END);
    await release(END - 1);
    const before = await rows();
    await release(END);
    const after = await rows();
    const digest = after.at(-1);

    expect(before.map(({ status }) => status)).toStrictEqual(
      Array.from({ length: 5 }, () => 'deferred'),
    );
    expect(digest).toStrictEqual({
      id: catchUp + 1,
      kind: 'quiet_hours_digest',
      status: 'to_send',
      into: null,
      scheduledSendAt: new Date(END),
    });
    expect(after.slice(0, -1).map(({ id, status, into }) => [id, status, into])).toStrictEqual([
      ...ids.map((id) => [id, 'grouped', digest?.id]),
      [later, 'deferred', null],
      [catchUp, 'deferred', null],
    ]);
    const events = await db
      .select({
        messageId: notificationMessageEvents.messageId,
        eventId: notificationMessageEvents.playerEventId,
      })
      .from(notificationMessageEvents)
      .orderBy(asc(notificationMessageEvents.playerEventId));
    expect(events).toStrictEqual([
      { messageId: digest?.id, eventId: first },
      { messageId: digest?.id, eventId: second },
    ]);
    const entries = await db
      .select({ key: journalEntries.messageKey, params: journalEntries.messageParams })
      .from(journalEntries)
      .orderBy(asc(journalEntries.id));
    expect(entries).toStrictEqual(
      ['backtest_requests', 'type_proposals', 'backtest_requests'].map((category) => ({
        key: 'telegram_message_grouped',
        params: { category },
      })),
    );
  });

  it('[TEL-19] [TEL-20] [CL-TEL-11] sends alone a single message, the alerts up to the threshold, and every message of an end whose digest exists already, and groups the alerts beyond the threshold', async () => {
    await setOwnerParam(db, 'notifications.alertGroupingThreshold', 2);
    const single = await deferred('new_type_proposal', END);
    const alerts = [await deferred('alert', NEXT_END), await deferred('alert', NEXT_END)];
    await release(NEXT_END);
    const overrides = { kind: 'quiet_hours_digest', scheduledSendAt: new Date(NEXT_END) } as const;
    await insertNotificationMessage(db, { overrides });
    const late = [
      await deferred('incident_start', NEXT_END),
      await deferred('new_type_proposal', NEXT_END),
    ];
    await release(NEXT_END);
    const beyond = [
      await deferred('alert', THIRD_END),
      await deferred('alert', THIRD_END),
      await deferred('alert', THIRD_END),
    ];
    await release(THIRD_END);

    const released = await rows();
    const digest = (beyond.at(-1) ?? 0) + 1;
    expect(released.map(({ id, status, into }) => [id, status, into])).toStrictEqual([
      [single, 'to_send', null],
      ...alerts.map((id) => [id, 'to_send', null]),
      [(alerts[1] ?? 0) + 1, 'to_send', null],
      ...late.map((id) => [id, 'to_send', null]),
      ...beyond.map((id) => [id, 'grouped', digest]),
      [digest, 'to_send', null],
    ]);
  });

  it('locks the event rows of the due messages, then the messages, each in ascending identifier and before any write, and groups each end into its own digest, the ends in order', async () => {
    await insertEventType(db);
    const { id: playerId } = await insertPlayer(db);
    const events = await Promise.all(
      [1, 2, 3, 4].map(async () => insertDetectedEvent(db, { playerId })),
    );
    const [e1 = 0, e2 = 0, e3 = 0, e4 = 0] = events.map(({ id }) => id);
    // The two lower identifiers wait for the later end.
    const later = [
      await deferred('backtest_request_to_do', NEXT_END, [e1]),
      await deferred('new_type_proposal', NEXT_END, [e2]),
    ];
    const earlier = [
      await deferred('incident_start', END, [e3]),
      await deferred('backtest_request_to_do', END, [e4]),
    ];
    const ids = [...later, ...earlier];

    const statements = await releaseStatements(NEXT_END);

    expect(statements.slice(0, 3)).toStrictEqual([
      dueRead(NEXT_END),
      eventRowsLock(ids),
      messagesLock(NEXT_END, ids),
    ]);
    const digest = (ids.at(-1) ?? 0) + 1;
    const released = await rows();
    expect(
      released.map(({ id, status, into, scheduledSendAt }) => [id, status, into, scheduledSendAt]),
    ).toStrictEqual([
      ...later.map((id) => [id, 'grouped', digest + 1, new Date(NEXT_END)]),
      ...earlier.map((id) => [id, 'grouped', digest, new Date(END)]),
      [digest, 'to_send', null, new Date(END)],
      [digest + 1, 'to_send', null, new Date(NEXT_END)],
    ]);
    const grouped = await db
      .select({ key: journalEntries.messageKey, objectId: journalEntries.lot2ObjectId })
      .from(journalEntries)
      .orderBy(asc(journalEntries.id));
    expect(grouped).toStrictEqual(
      [...earlier, ...later].map((objectId) => ({ key: 'telegram_message_grouped', objectId })),
    );
  });

  it('judges each due message again under its lock: one discarded meanwhile stays discarded, and the other leaves alone', async () => {
    const dismissed = await deferred('new_type_proposal', END);
    const other = await deferred('incident_start', END);
    const statements: Statement[] = [];
    const writes: Promise<unknown>[] = [];

    await db.transaction(async (tx) => {
      // Sent just before the lock of the messages, which PGlite runs after it.
      recordStatements(tx, statements, (query) => {
        const isMessagesLock =
          query.includes('from "notification_messages"') && query.endsWith('for update');
        if (isMessagesLock && writes.length === 0) {
          writes.push(
            tx
              .update(notificationMessages)
              .set({ status: 'discarded', discardReason: 'moot' })
              .where(eq(notificationMessages.id, dismissed))
              .execute(),
          );
        }
      });
      await releaseDeferred(tx, toEpochMs(END));
      await Promise.all(writes);
    });

    const released = await rows();
    expect(released.map(({ id, status, into }) => [id, status, into])).toStrictEqual([
      [dismissed, 'discarded', null],
      [other, 'to_send', null],
    ]);
    const firstWords = statements.slice(1, 4).map(({ query }) => query.split(' where ', 1)[0]);
    expect(firstWords).toStrictEqual([
      'select "id" from "notification_message_events"',
      'update "notification_messages" set "status" = $1, "discard_reason" = $2',
      'select "id", "kind", "is_urgent", "scheduled_send_at" from "notification_messages"',
    ]);
  });

  it('locks nothing when no message is due', async () => {
    await deferred('new_type_proposal', END);

    await expect(releaseStatements(END - 1)).resolves.toStrictEqual([dueRead(END - 1)]);
  });
});
