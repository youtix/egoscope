import { asc, eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished } from 'vitest';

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
} from '@/lib/testing';

import { discardAsMoot, discardPendingFor } from './event-messages';

import type { NewNotificationMessageRow, NotificationMessageRow } from './types';
import type { Database, Transaction } from '@/lib/db';

// The instant of a send or a failure, which no rule here reads.
const AT = new Date(Date.UTC(2026, 10, 30, 21));
const SENT = {
  status: 'sent',
  sentAt: AT,
  text: 'Egoscope · A media storm',
  chatId: 700_000_001,
  telegramMessageId: 4101,
} as const;
const FAILED = {
  status: 'failed',
  attemptCount: 3,
  firstFailureAt: AT,
  lastFailureAt: AT,
  lastFailureKind: 'temporary',
} as const;
const MOOT = { status: 'discarded', discardReason: 'moot' } as const;

/** A statement that the database received, its text and its parameters kept apart. */
type Statement = Readonly<{ query: string; params: readonly unknown[] }>;

/**
 * Notes in `statements`, in order, the text and parameters of every statement that `session`
 * sends from now on, as the query logger of its session receives them.
 */
function recordStatements(session: Database | Transaction, statements: Statement[]): void {
  Object.assign(session._.session, {
    logger: {
      logQuery: (query: string, params: readonly unknown[]) => {
        statements.push({ query, params });
      },
    },
  });
}

/** The lock of the rows that tie the event `eventId` to messages. */
const rowsLock = (eventId: number): Statement => ({
  query:
    'select "message_id" from "notification_message_events" where "notification_message_events"."player_event_id" = $1 order by "notification_message_events"."id" asc for update',
  params: [eventId],
});

/** The lock of the messages `ids`, given in that order. */
const placeholder = (index: number) => `$${String(index + 1)}`;
const messagesLock = (ids: readonly number[]): Statement => ({
  query: `select "id", "kind", "status" from "notification_messages" where "notification_messages"."id" in (${ids.map((_, index) => placeholder(index)).join(', ')}) order by "notification_messages"."id" asc for update`,
  params: ids,
});

const alertDiscarded = (objectId: number) => ({
  key: 'telegram_message_discarded',
  params: { category: 'alerts' },
  objectId,
});

/** A database of its own, with a player and his two detected events E and F. */
async function seeded() {
  const created = await createTestDatabase();
  onTestFinished(created.close);
  const { db } = created;
  await insertEventType(db);
  const player = await insertPlayer(db);
  const e = await insertDetectedEvent(db, { playerId: player.id });
  const f = await insertDetectedEvent(db, { playerId: player.id });
  /** Writes a message with `values`, naming the events `eventIds`, and gives its id. */
  const message = async (values: Partial<NewNotificationMessageRow>, eventIds: number[]) => {
    const { id } = await insertNotificationMessage(db, { overrides: values });
    for (const playerEventId of eventIds) {
      await insertMessageEvent(db, { messageId: id, playerEventId });
    }
    return id;
  };
  const messages = async () =>
    db.select().from(notificationMessages).orderBy(asc(notificationMessages.id));
  const eventRows = async () =>
    db
      .select({
        messageId: notificationMessageEvents.messageId,
        eventId: notificationMessageEvents.playerEventId,
      })
      .from(notificationMessageEvents)
      .orderBy(asc(notificationMessageEvents.id));
  const journal = async () =>
    db
      .select({
        key: journalEntries.messageKey,
        params: journalEntries.messageParams,
        objectId: journalEntries.lot2ObjectId,
      })
      .from(journalEntries)
      .where(eq(journalEntries.messageKey, 'telegram_message_discarded'))
      .orderBy(asc(journalEntries.id));
  return { db, e: e.id, f: f.id, message, messages, eventRows, journal };
}

type World = Awaited<ReturnType<typeof seeded>>;

/** The nine messages of the dismissal of E, m1 to m9, F naming m1 and m9 too. */
async function nineMessages({ e, f, message }: World) {
  const m1 = await message({ kind: 'alert' }, [e, f]);
  const m2 = await message({ kind: 'alert_update', status: 'deferred' }, [e]);
  const m3 = await message({ kind: 'tracked_game_result', ...FAILED }, [e]);
  const m4 = await message({ kind: 'alert', ...SENT }, [e]);
  const m5 = await message({ kind: 'pass_digest' }, [e]);
  const m6 = await message({ kind: 'catch_up', status: 'deferred' }, [e]);
  const groupedIntoMessageId = m5;
  const m7 = await message({ kind: 'alert_update', status: 'grouped', groupedIntoMessageId }, [e]);
  const disabled = { status: 'discarded', discardReason: 'category_disabled' } as const;
  const m8 = await message({ kind: 'alert', ...disabled }, [e]);
  const m9 = await message({ kind: 'alert' }, [f]);
  return [m1, m2, m3, m4, m5, m6, m7, m8, m9] as const;
}

const dismiss = async (db: Database, eventId: number) =>
  db.transaction(async (tx) => discardPendingFor(tx, { kind: 'event', eventId }, 'dismissal'));

/** The rows `before`, with the messages `ids` discarded as moot. */
const withMoot = (before: readonly NotificationMessageRow[], ids: readonly number[]) =>
  before.map((row) => (ids.includes(row.id) ? { ...row, ...MOOT } : row));

describe('the dismissal of an event', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[TEL-38] [CL-TEL-31] discards the pending single messages that name it, leaves the digest, the catch-up, the grouped, sent and discarded ones, and keeps every event row', async () => {
    const world = await seeded();
    const { db, e, f } = world;
    const [m1, m2, m3, m4, m5, m6, m7, m8, m9] = await nineMessages(world);
    const before = await world.messages();

    await dismiss(db, e);

    await expect(world.messages()).resolves.toStrictEqual(withMoot(before, [m1, m2, m3]));
    await expect(world.eventRows()).resolves.toStrictEqual(
      [
        [m1, e],
        [m1, f],
        [m2, e],
        [m3, e],
        [m4, e],
        [m5, e],
        [m6, e],
        [m7, e],
        [m8, e],
        [m9, f],
      ].map(([messageId, eventId]) => ({ messageId, eventId })),
    );
    await expect(world.journal()).resolves.toStrictEqual([alertDiscarded(m1), alertDiscarded(m2)]);
  });

  it('[TEL-38] changes nothing and journals nothing when called a second time', async () => {
    const world = await seeded();
    await nineMessages(world);
    await dismiss(world.db, world.e);
    const after = { messages: await world.messages(), rows: await world.eventRows() };

    await dismiss(world.db, world.e);

    expect({ messages: await world.messages(), rows: await world.eventRows() }).toStrictEqual(
      after,
    );
    await expect(world.journal()).resolves.toHaveLength(2);
  });

  it('[TEL-38] locks the event’s rows, then every message they name, each FOR UPDATE in ascending id, before its first write', async () => {
    const world = await seeded();
    const [m1, m2, m3, m4, m5, m6, m7, m8] = await nineMessages(world);
    const statements: Statement[] = [];

    await world.db.transaction(async (tx) => {
      recordStatements(tx, statements);
      await discardPendingFor(tx, { kind: 'event', eventId: world.e }, 'dismissal');
    });

    const firstUpdate = statements.findIndex(({ query }) => query.startsWith('update '));
    expect(statements.slice(0, firstUpdate)).toStrictEqual([
      rowsLock(world.e),
      messagesLock([m1, m2, m3, m4, m5, m6, m7, m8]),
    ]);
  });
});

const discard = async (db: Database, ids: readonly number[]) =>
  db.transaction(async (tx) => discardAsMoot(tx, ids));

describe('the discard as moot', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[TEL-38] discards a test message to send, whose kind has no category, with no journal entry', async () => {
    const world = await seeded();
    const id = await world.message({}, []);

    await discard(world.db, [id]);

    await expect(world.messages()).resolves.toMatchObject([{ id, ...MOOT }]);
    await expect(world.journal()).resolves.toStrictEqual([]);
  });

  it('[TEL-38] locks the messages it is given in descending order in ascending id', async () => {
    const world = await seeded();
    const first = await world.message({ kind: 'alert' }, []);
    const second = await world.message({ kind: 'alert_update' }, []);
    const statements: Statement[] = [];

    await world.db.transaction(async (tx) => {
      recordStatements(tx, statements);
      await discardAsMoot(tx, [second, first]);
    });

    expect(statements[0]).toStrictEqual(messagesLock([second, first]));
    await expect(world.journal()).resolves.toStrictEqual([
      alertDiscarded(first),
      alertDiscarded(second),
    ]);
  });

  it('[TEL-38] leaves a message already sent as it is', async () => {
    const world = await seeded();
    const id = await world.message({ kind: 'alert', ...SENT }, []);
    const before = await world.messages();

    await discard(world.db, [id]);

    await expect(world.messages()).resolves.toStrictEqual(before);
    await expect(world.journal()).resolves.toStrictEqual([]);
  });

  it('[TEL-38] [CL-TEL-12] leaves a pending pass digest, quiet-hours digest and catch-up as they are', async () => {
    const world = await seeded();
    const ids = [
      await world.message({ kind: 'pass_digest' }, []),
      await world.message({ kind: 'quiet_hours_digest', status: 'deferred' }, []),
      await world.message({ kind: 'catch_up', ...FAILED }, []),
    ];
    const before = await world.messages();

    await discard(world.db, ids);

    await expect(world.messages()).resolves.toStrictEqual(before);
  });

  it('sends no statement for no message, and no write when none of them is pending', async () => {
    const world = await seeded();
    const id = await world.message({ kind: 'alert', ...SENT }, []);
    const statements: Statement[] = [];

    await world.db.transaction(async (tx) => {
      recordStatements(tx, statements);
      await discardAsMoot(tx, []);
      await discardAsMoot(tx, [id]);
    });

    expect(statements).toStrictEqual([messagesLock([id])]);
  });
});
