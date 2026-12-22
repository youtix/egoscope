import { asc } from 'drizzle-orm';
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

import type { Database } from '@/lib/db';

// Three ends of the quiet hours, 08:00 in Paris, and an instant of the first night.
const NIGHT = toEpochMs(Date.UTC(2026, 10, 20, 23));
const END = toEpochMs(Date.UTC(2026, 10, 21, 7));
const NEXT_END = toEpochMs(Date.UTC(2026, 10, 22, 7));
const THIRD_END = toEpochMs(Date.UTC(2026, 10, 23, 7));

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
});
