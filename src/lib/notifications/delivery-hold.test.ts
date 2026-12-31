import { asc, like } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase, journalEntries, notificationMessages } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertEventType,
  insertMessageFact,
  insertNotificationMessage,
  insertPlayer,
  insertSheetSection,
  insertSheetSnapshot,
  insertTelegramLink,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { holdForSend } from './delivery-hold';

import type { NewNotificationMessageRow, NewTelegramLinkRow } from './types';
import type { Database, Transaction } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 11, 14, 12));
const CHAT = 700_000_002;
const UNKNOWN_ID = 999;
const FAILED = {
  status: 'failed',
  attemptCount: 1,
  firstFailureAt: new Date(AT),
  lastFailureAt: new Date(AT),
  lastFailureKind: 'temporary',
} as const;
const SENT = {
  status: 'sent',
  sentAt: new Date(AT),
  text: 'Sent.',
  chatId: CHAT,
  telegramMessageId: 1,
} as const;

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

describe('what a send holds', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    onTestFinished(installFakeClock(fixedClock(AT)));
  }, DATABASE_TEST_TIMEOUT_MS);

  const link = async (overrides: Partial<NewTelegramLinkRow> = {}) =>
    insertTelegramLink(db, { overrides: { chatId: CHAT, ...overrides } });
  const insert = async (overrides: Partial<NewNotificationMessageRow>) =>
    insertNotificationMessage(db, { overrides });
  const hold = async (id: number) => db.transaction(async (tx) => holdForSend(tx, id));
  const messages = async () =>
    db.select().from(notificationMessages).orderBy(asc(notificationMessages.id));
  const journal = async () =>
    db
      .select({
        key: journalEntries.messageKey,
        params: journalEntries.messageParams,
        id: journalEntries.lot2ObjectId,
      })
      .from(journalEntries)
      .where(like(journalEntries.messageKey, 'telegram%'));

  /** Writes an alert to send whose sheet's verdict at issue is inconclusive. */
  async function insertInconclusiveAlert() {
    await insertEventType(db);
    const { id: playerId } = await insertPlayer(db);
    const sheet = await insertAlertSheet(db, { playerId });
    const section = await insertSheetSection(db, { alertSheetId: sheet.id });
    const overrides = { verdictLevel: 'inconclusive', verdictDirection: null } as const;
    await insertSheetSnapshot(db, { owner: { sectionId: section.id }, overrides });
    const message = await insert({ kind: 'alert' });
    await insertMessageFact(db, { message, overrides: { alertSheetId: sheet.id } });
    return message;
  }

  it('[DSN-31] gives the linked chat and the row of the message asked for', async () => {
    await link();
    await insert({ kind: 'alert' });
    const message = await insert({ kind: 'incident_start' });

    await expect(hold(message.id)).resolves.toStrictEqual({ chat: CHAT, message });
  });

  it.each([
    ['deferred', { status: 'deferred', scheduledSendAt: new Date(AT) }],
    ['sent', SENT],
    ['grouped', { status: 'grouped' }],
    ['discarded', { status: 'discarded', discardReason: 'moot' }],
    ['failed', FAILED],
  ] as const)('[TEL-33] gives nothing for a message that is %s', async (_, state) => {
    await link();
    const message = await insert({ kind: 'alert', ...state });

    await expect(hold(message.id)).resolves.toBeNull();
    expect(await messages()).toStrictEqual([message]);
  });

  it('[TEL-33] gives nothing for an unknown message', async () => {
    await link();
    const message = await insert({ kind: 'alert' });

    await expect(hold(UNKNOWN_ID)).resolves.toBeNull();
    expect(await messages()).toStrictEqual([message]);
  });

  it.each([
    ['is broken and keeps its chat', [{ status: 'broken' }]],
    ['awaits its chat', [{ status: 'awaiting_confirmation', chatId: null, linkedAt: null }]],
    ['does not exist', []],
  ] as const)('[DSN-31] gives nothing when the link %s', async (_, states) => {
    for (const state of states) {
      await link(state);
    }
    const message = await insert({ kind: 'alert' });

    await expect(hold(message.id)).resolves.toBeNull();
    expect(await messages()).toStrictEqual([message]);
  });

  it.each([
    ['the master switch', 'notifications.enabled', 'notifications_suspended'],
    ['the category of the alerts', 'notifications.category.alerts', 'category_disabled'],
    ['the inconclusive alerts', 'notifications.inconclusiveAlerts', 'category_disabled'],
  ] as const)(
    '[TEL-16] [CL-TEL-20] discards and journals once the inconclusive alert to send with %s off',
    async (_, key, discardReason) => {
      await link();
      const message = await insertInconclusiveAlert();
      await setOwnerParam(db, key, false);

      await expect(hold(message.id)).resolves.toBeNull();
      expect(await messages()).toStrictEqual([{ ...message, status: 'discarded', discardReason }]);
      expect(await journal()).toStrictEqual([
        { key: 'telegram_message_discarded', params: { category: 'alerts' }, id: message.id },
      ]);
    },
  );

  it('[TEL-16] [CL-TEL-20] gives the link confirmation alone with the master switch off, a digest discarded without an entry', async () => {
    await link();
    const digest = await insert({ kind: 'quiet_hours_digest', scheduledSendAt: new Date(AT) });
    const confirmation = await insert({ kind: 'link_confirmation' });
    await setOwnerParam(db, 'notifications.enabled', false);

    await expect(hold(digest.id)).resolves.toBeNull();
    await expect(hold(confirmation.id)).resolves.toStrictEqual({
      chat: CHAT,
      message: confirmation,
    });
    expect(await messages()).toStrictEqual([
      { ...digest, status: 'discarded', discardReason: 'notifications_suspended' },
      confirmation,
    ]);
    expect(await journal()).toStrictEqual([]);
  });

  it('[TEL-16] [DSN-31] holds the link, discards what the settings refuse, then reads the message once, held', async () => {
    await link();
    const message = await insert({ kind: 'alert' });
    await setOwnerParam(db, 'notifications.category.trackedResults', false);
    const statements: string[] = [];

    await db.transaction(async (tx) => {
      recordStatements(tx, statements);
      await holdForSend(tx, message.id);
    });

    const onRows = statements.filter((each) =>
      /"telegram_links"|"notification_messages"/u.test(each),
    );
    expect(onRows).toStrictEqual([
      expect.stringMatching(/^select .* from "telegram_links" for update$/u),
      expect.stringMatching(/^update "notification_messages" set "status" = /u),
      expect.stringMatching(/^update "notification_messages" set "status" = /u),
      expect.stringMatching(
        /^select .* from "notification_messages" where "notification_messages"\."id" = \$1 for update$/u,
      ),
    ]);
  });
});
