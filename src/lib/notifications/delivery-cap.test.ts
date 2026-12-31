import { asc, like } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import {
  createTestDatabase,
  journalEntries,
  journalTechnicalDetails,
  notificationDailyCounts,
  notificationMessages,
  telegramLinks,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertNotificationDailyCount,
  insertNotificationMessage,
  insertTelegramLink,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import {
  applyCap,
  countSent,
  discardHeld,
  holdDay,
  recordSent,
  SERVICE_MESSAGE_KINDS,
} from './delivery-cap';
import { categoryOf } from './linking';

import type { NewNotificationMessageRow, NotificationMessageRow } from './types';
import type { Database, Transaction } from '@/lib/db';

// 00:30 on 15 December in Paris, the owner's zone by default, and 18:30 on the 14th in New York.
const AT = toEpochMs(Date.UTC(2026, 11, 14, 23, 30));
const TWO_DAYS_MS = 172_800_000;
const CLOCK = toEpochMs(AT + TWO_DAYS_MS);
const DAY = toIsoDate('2026-12-15');
const DAY_BEFORE = toIsoDate('2026-12-14');
const CHAT = 700_000_002;
const TEXT = 'Egoscope · Alert about an invented player';
const DEFAULT_CAP = 20;
const DELIVERY = { sentAt: AT, chat: CHAT, text: TEXT, telegramMessageId: 41 } as const;
const SENT = {
  status: 'sent',
  sentAt: new Date(AT),
  text: TEXT,
  chatId: CHAT,
  telegramMessageId: 41,
} as const;
const FAILED = {
  status: 'failed',
  attemptCount: 2,
  firstFailureAt: new Date(AT - TWO_DAYS_MS),
  lastFailureAt: new Date(AT),
  lastFailureKind: 'temporary',
  lastFailureReason: 'Too Many Requests',
} as const;
const CAPPED = { status: 'discarded', discardReason: 'daily_cap' } as const;
const CAP_REACHED = { messageKey: 'telegram_daily_cap_reached' };

/** The columns of a journal entry that a message's entry leaves empty, or that all of them share. */
const ENTRY = {
  id: expect.any(Number) as unknown,
  occurredAt: new Date(CLOCK),
  category: 'telegram_message',
  level: 'info',
  messageParams: {},
  playerId: null,
  playerEventId: null,
  eventTypeId: null,
  backtestRequestId: null,
  importId: null,
  caseId: null,
  incidentId: null,
  taskRunId: null,
  lot2ObjectKind: null,
  lot2ObjectId: null,
};

/** The whole entry `messageKey` of the message `id`, with `messageParams`. */
const entryOf = (messageKey: string, id: number, messageParams: Record<string, string>) => ({
  ...ENTRY,
  messageKey,
  messageParams,
  lot2ObjectKind: 'notification_message',
  lot2ObjectId: id,
});

/** Notes every statement that `tx` sends from now on, as its query logger receives it. */
function recordStatements(tx: Transaction, statements: string[]): void {
  Object.assign(tx._.session, {
    logger: {
      logQuery: (query: string) => {
        statements.push(query);
      },
    },
  });
}

describe('the day, the cap and the records', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    onTestFinished(installFakeClock(fixedClock(CLOCK)));
  }, DATABASE_TEST_TIMEOUT_MS);

  const insert = async (overrides: Partial<NewNotificationMessageRow>) =>
    insertNotificationMessage(db, { overrides });
  const insertCount = async (sentCount: number, capDay = DAY) =>
    insertNotificationDailyCount(db, { capDay, overrides: { sentCount } });
  const messages = async () =>
    db.select().from(notificationMessages).orderBy(asc(notificationMessages.id));
  /** The count of each day, in order. */
  const counts = async () => {
    const days = await db
      .select()
      .from(notificationDailyCounts)
      .orderBy(asc(notificationDailyCounts.capDay));
    return days.map(({ capDay, sentCount }) => [capDay, sentCount]);
  };
  const cap = async (message: NotificationMessageRow) =>
    db.transaction(async (tx) => applyCap(tx, message, AT));

  /**
   * The whole entries of the Telegram messages, once checked that no entry of the journal holds a technical detail, the text or the chat.
   */
  const journal = async () => {
    const everything = await db.select().from(journalEntries);
    expect(JSON.stringify(everything)).not.toContain(TEXT);
    expect(JSON.stringify(everything)).not.toContain(String(CHAT));
    expect(await db.select().from(journalTechnicalDetails)).toStrictEqual([]);
    return db
      .select()
      .from(journalEntries)
      .where(like(journalEntries.messageKey, 'telegram%'))
      .orderBy(asc(journalEntries.id));
  };

  it('[TEL-34] names each kind of message in the journal by its category or by itself, never both and never neither', () => {
    const kinds = notificationMessages.kind.enumValues;

    expect(kinds.filter((kind) => categoryOf(kind) === undefined)).toStrictEqual(
      kinds.filter((kind) => SERVICE_MESSAGE_KINDS.some((each) => each === kind)),
    );
    expect(SERVICE_MESSAGE_KINDS).toHaveLength(7);
  });

  describe('the records', () => {
    it('[TEL-33] [TEL-34] keeps what a sent alert was, counts it on its day and journals it once', async () => {
      const link = await insertTelegramLink(db, { overrides: { chatId: CHAT, rowVersion: 3 } });
      await insertCount(5, DAY_BEFORE);
      await insertCount(7);
      const message = await insert({ kind: 'alert' });
      const other = await insert({ kind: 'alert' });

      await db.transaction(async (tx) => recordSent(tx, message, { ...DELIVERY, capDay: DAY }));

      expect(await messages()).toStrictEqual([{ ...message, ...SENT }, other]);
      expect(await counts()).toStrictEqual([
        [DAY_BEFORE, 5],
        [DAY, 8],
      ]);
      expect(await db.select().from(telegramLinks)).toStrictEqual([
        { ...link, lastSuccessfulSendAt: new Date(AT) },
      ]);
      expect(await journal()).toStrictEqual([
        entryOf('telegram_message_sent', message.id, { category: 'alerts' }),
      ]);
    });

    it.each([
      ['link_confirmation', 7],
      ['test_message', 8],
      ['pass_digest', 8],
      ['quiet_hours_digest', 8],
      ['catch_up', 8],
      ['daily_cap_reached', 7],
      ['chat_unlinked_notice', 8],
    ] as const)(
      '[TEL-34] [CL-TEL-07] journals a sent %s by its kind, the count of 7 then at %i',
      async (kind, count) => {
        await insertCount(7);
        const capDay = kind === 'daily_cap_reached' ? DAY : null;
        const message = await insert({ kind, capDay });

        await db.transaction(async (tx) => recordSent(tx, message, { ...DELIVERY, capDay: DAY }));

        expect(await messages()).toStrictEqual([{ ...message, ...SENT }]);
        expect(await counts()).toStrictEqual([[DAY, count]]);
        expect(await journal()).toStrictEqual([
          entryOf('telegram_service_message_sent', message.id, { message: kind }),
        ]);
      },
    );

    it('[TEL-22] [CL-TEL-19] counts a test message by its kind, its row left to its sender', async () => {
      const link = await insertTelegramLink(db);
      await insertCount(7);

      await db.transaction(async (tx) =>
        countSent(tx, 'test_message', { capDay: DAY, sentAt: AT }),
      );

      expect(await counts()).toStrictEqual([[DAY, 8]]);
      expect(await db.select().from(telegramLinks)).toStrictEqual([
        { ...link, lastSuccessfulSendAt: new Date(AT) },
      ]);
      expect([await messages(), await journal()]).toStrictEqual([[], []]);
    });

    it.each([
      [
        'incident_start',
        'moot',
        { key: 'telegram_message_discarded', params: { category: 'incidents' } },
      ],
      [
        'pass_digest',
        'daily_cap',
        { key: 'telegram_service_message_discarded', params: { message: 'pass_digest' } },
      ],
    ] as const)(
      '[TEL-33] [TEL-34] discards one %s as %s and journals it once',
      async (kind, discardReason, { key, params }) => {
        const message = await insert({ kind });
        const other = await insert({ kind });

        await db.transaction(async (tx) => discardHeld(tx, message, discardReason));

        expect(await messages()).toStrictEqual([
          { ...message, status: 'discarded', discardReason },
          other,
        ]);
        expect(await journal()).toStrictEqual([entryOf(key, message.id, params)]);
      },
    );

    it('[TEL-33] [TEL-34] records a failed message sent or discarded, its failures kept', async () => {
      await insertCount(0);
      const sent = await insert({ kind: 'alert', ...FAILED });
      const moot = await insert({ kind: 'alert', ...FAILED });

      await db.transaction(async (tx) => {
        await recordSent(tx, sent, { ...DELIVERY, capDay: DAY });
        await discardHeld(tx, moot, 'moot');
      });

      expect(await messages()).toStrictEqual([
        { ...sent, ...SENT },
        { ...moot, status: 'discarded', discardReason: 'moot' },
      ]);
      expect(await journal()).toStrictEqual([
        entryOf('telegram_message_sent', sent.id, { category: 'alerts' }),
        entryOf('telegram_message_discarded', moot.id, { category: 'alerts' }),
      ]);
    });
  });

  describe('the daily cap', () => {
    it('[TEL-22] counts on the owner’s day of the send, in the zone in force', async () => {
      const inParis = await db.transaction(async (tx) => holdDay(tx, AT));
      await setOwnerParam(db, 'display.timeZone', 'America/New_York');
      await insert({ kind: 'daily_cap_reached', capDay: DAY });
      const inNewYork = await db.transaction(async (tx) => holdDay(tx, AT));

      const empty = { sentCount: 0, capMessageExists: false };
      expect(inParis).toStrictEqual({ capDay: DAY, ...empty });
      expect(inNewYork).toStrictEqual({ capDay: DAY_BEFORE, ...empty });
      expect(await counts()).toStrictEqual([
        [DAY_BEFORE, 0],
        [DAY, 0],
      ]);
    });

    it.each([
      ['by default', DEFAULT_CAP, []],
      ['set by the owner', 3, [3]],
    ])(
      '[TEL-22] [CA-TEL-17] [CL-TEL-07] replaces the first message past the cap %s of %i by one cap message, then discards every other, urgent or not',
      async (_, dailyCap, ownerValues) => {
        for (const value of ownerValues) {
          await setOwnerParam(db, 'notifications.dailyCap', value);
        }
        await insertCount(dailyCap - 1);
        const first = await insert({ kind: 'incident_start' });
        const urgent = await insert({ kind: 'alert', isUrgent: true });
        const confirmation = await insert({ kind: 'link_confirmation' });
        const waiting = await insert({ kind: 'alert' });
        const capMessage = {
          ...waiting,
          id: waiting.id + 1,
          kind: 'daily_cap_reached',
          capDay: DAY,
          createdAt: new Date(AT),
        } as const;

        const belowTheCap = [await cap(first), await messages(), await journal()];
        await db.transaction(async (tx) => countSent(tx, 'alert', { capDay: DAY, sentAt: AT }));
        const atTheCap = [await cap(first), await messages()];
        const later = [await cap(urgent), await cap(confirmation), await cap(capMessage)];

        const leaves = { kind: 'send', capDay: DAY };
        expect(belowTheCap).toStrictEqual([leaves, [first, urgent, confirmation, waiting], []]);
        const replaced = {
          kind: 'cap_message',
          capDay: DAY,
          message: { id: capMessage.id, kind: 'daily_cap_reached', capDay: DAY },
        };
        const discarded = { ...first, ...CAPPED };
        expect(atTheCap).toStrictEqual([
          replaced,
          [discarded, urgent, confirmation, waiting, capMessage],
        ]);
        expect(later).toStrictEqual([{ kind: 'discarded' }, leaves, leaves]);
        expect([await messages(), await counts()]).toStrictEqual([
          [discarded, { ...urgent, ...CAPPED }, confirmation, waiting, capMessage],
          [[DAY, dailyCap]],
        ]);
        expect(await journal()).toStrictEqual([
          entryOf('telegram_message_discarded', first.id, { category: 'incidents' }),
          { ...ENTRY, ...CAP_REACHED, level: 'warning' },
          entryOf('telegram_message_discarded', urgent.id, { category: 'alerts' }),
        ]);
      },
    );

    it('[TEL-22] gives today its own cap message, whatever the day before had', async () => {
      await insertCount(DEFAULT_CAP);
      await insert({ kind: 'daily_cap_reached', capDay: DAY_BEFORE });
      const message = await insert({ kind: 'alert' });

      await expect(cap(message)).resolves.toStrictEqual({
        kind: 'cap_message',
        capDay: DAY,
        message: { id: message.id + 1, kind: 'daily_cap_reached', capDay: DAY },
      });
    });

    it.each([
      ['to send', {}],
      ['sent', SENT],
      ['failed', FAILED],
      ['discarded', { status: 'discarded', discardReason: 'unlinked' }],
    ] as const)(
      '[TEL-22] discards the next message with no second cap message when the one of the day is %s',
      async (_, state) => {
        await insertCount(DEFAULT_CAP);
        const capMessage = await insert({ kind: 'daily_cap_reached', capDay: DAY, ...state });
        const message = await insert({ kind: 'alert' });

        await expect(cap(message)).resolves.toStrictEqual({ kind: 'discarded' });

        expect(await messages()).toStrictEqual([capMessage, { ...message, ...CAPPED }]);
        expect(await journal()).toStrictEqual([
          entryOf('telegram_message_discarded', message.id, { category: 'alerts' }),
        ]);
      },
    );

    it('[TEL-22] holds the day before it reads the count and looks for the cap message', async () => {
      const message = await insert({ kind: 'alert' });
      const statements: string[] = [];

      await db.transaction(async (tx) => {
        recordStatements(tx, statements);
        await applyCap(tx, message, AT);
      });

      const onRows = statements.filter((each) =>
        /"notification_daily_counts"|"notification_messages"/u.test(each),
      );
      expect(onRows).toStrictEqual([
        expect.stringMatching(
          /^insert into "notification_daily_counts" .* on conflict \("cap_day"\) do update .* returning /u,
        ),
        expect.stringMatching(/^select .* from "notification_messages" where .*"cap_day" = \$1$/u),
      ]);
    });
  });
});
