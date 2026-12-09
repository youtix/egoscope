import { beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { createFakeTelegram } from '@/lib/telegram';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertLinkCode,
  insertNotificationMessage,
  insertTelegramLink,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { botUsername, failedCount, linkStatus, messages } from './queries';

import type { Database } from '@/lib/db';
import type { FakeTelegram } from '@/lib/telegram';

const NOW = toEpochMs(Date.UTC(2026, 10, 21, 9));
const MINUTE_MS = 60_000;
const LINKED_AT = new Date(NOW - 60 * MINUTE_MS);
const LAST_SEND = new Date(NOW - 5 * MINUTE_MS);
const CHAT_ID = 700_000_101;
// The time a call to the fake bot may take, far more than it needs.
const CALL_BUDGET_MS = 60_000;
/** The context of a call to the fake bot. */
const ctx = () => ({
  deadline: toEpochMs(NOW + CALL_BUDGET_MS),
  signal: new AbortController().signal,
});
const FAILURE = {
  status: 'failed',
  attemptCount: 3,
  firstFailureAt: new Date(NOW - 3 * MINUTE_MS),
  lastFailureAt: new Date(NOW - MINUTE_MS),
  lastFailureKind: 'temporary',
  lastFailureReason: '429: Too Many Requests',
} as const;

describe('the reads of the Telegram notifications', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(NOW));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  describe('linkStatus', () => {
    it('[TEL-32] reads a link never made as not linked', async () => {
      expect(await linkStatus(db)).toStrictEqual({
        status: 'not_linked',
        lastSuccessfulSendAt: null,
      });
    });

    it('[TEL-32] reads an unlinked link with its last successful send', async () => {
      await insertTelegramLink(db, {
        overrides: {
          status: 'not_linked',
          chatId: null,
          linkedAt: null,
          lastSuccessfulSendAt: LAST_SEND,
        },
      });

      expect(await linkStatus(db)).toStrictEqual({
        status: 'not_linked',
        lastSuccessfulSendAt: LAST_SEND.getTime(),
      });
    });

    it('[TEL-29] [TEL-32] reads a link awaiting confirmation with the expiry of its latest live code', async () => {
      await insertTelegramLink(db, {
        overrides: { status: 'awaiting_confirmation', chatId: null, linkedAt: null },
      });
      await insertLinkCode(db, {
        code: 'first',
        overrides: { expiresAt: new Date(NOW + 5 * MINUTE_MS) },
      });
      await insertLinkCode(db, { code: 'second' });
      await insertLinkCode(db, {
        code: 'third',
        overrides: { expiresAt: new Date(NOW + 2 * MINUTE_MS) },
      });

      expect(await linkStatus(db)).toStrictEqual({
        status: 'awaiting_confirmation',
        codeExpiresAt: NOW + 15 * MINUTE_MS,
        lastSuccessfulSendAt: null,
      });
    });

    it.each([
      ['expired now', { expiresAt: new Date(NOW) }],
      ['used', { usedAt: new Date(NOW - MINUTE_MS) }],
    ])('[TEL-29] reads a link awaiting a code %s as not linked', async (_, code) => {
      await insertTelegramLink(db, {
        overrides: { status: 'awaiting_confirmation', chatId: null, linkedAt: null },
      });
      await insertLinkCode(db, { overrides: code });

      expect(await linkStatus(db)).toStrictEqual({
        status: 'not_linked',
        lastSuccessfulSendAt: null,
      });
    });

    it('[TEL-32] reads a linked chat with the instant it was linked and its last successful send', async () => {
      await insertTelegramLink(db, {
        overrides: {
          chatId: CHAT_ID,
          statusChangedAt: LINKED_AT,
          linkedAt: LINKED_AT,
          lastSuccessfulSendAt: LAST_SEND,
        },
      });

      expect(await linkStatus(db)).toStrictEqual({
        status: 'linked',
        since: LINKED_AT.getTime(),
        codeExpiresAt: null,
        lastSuccessfulSendAt: LAST_SEND.getTime(),
      });
    });

    it('[TEL-30] [TEL-32] reads a linked chat with the expiry of the code that would replace it', async () => {
      await insertTelegramLink(db, { overrides: { statusChangedAt: LINKED_AT } });
      await insertLinkCode(db);

      expect(await linkStatus(db)).toMatchObject({
        status: 'linked',
        codeExpiresAt: NOW + 15 * MINUTE_MS,
      });
    });

    it('[TEL-32] [TEL-37] reads a broken link with the instant it broke', async () => {
      await insertTelegramLink(db, {
        overrides: {
          status: 'broken',
          statusChangedAt: LINKED_AT,
          lastSuccessfulSendAt: LAST_SEND,
        },
      });
      await insertLinkCode(db);

      expect(await linkStatus(db)).toStrictEqual({
        status: 'broken',
        since: LINKED_AT.getTime(),
        lastSuccessfulSendAt: LAST_SEND.getTime(),
      });
    });
  });

  describe('failedCount', () => {
    it('[TEL-32] [TEL-36] counts the messages in failure only', async () => {
      await insertNotificationMessage(db, { overrides: { kind: 'alert', ...FAILURE } });
      await insertNotificationMessage(db, { overrides: { kind: 'incident_start', ...FAILURE } });
      await insertNotificationMessage(db);
      await insertNotificationMessage(db, {
        overrides: { status: 'discarded', discardReason: 'unlinked' },
      });

      expect(await failedCount(db)).toBe(2);
    });
  });

  describe('messages', () => {
    it('[TEL-33] [TEL-34] lists the messages newest first, with kind, status, dates and failure reason, never a text', async () => {
      const older = await insertNotificationMessage(db, {
        overrides: { kind: 'alert', createdAt: new Date(NOW - 10 * MINUTE_MS), ...FAILURE },
      });
      const sent = await insertNotificationMessage(db, {
        overrides: {
          kind: 'link_confirmation',
          status: 'sent',
          sentAt: new Date(NOW),
          text: 'Egoscope is linked to this chat.',
          chatId: CHAT_ID,
          telegramMessageId: 7,
        },
      });
      const sameInstant = await insertNotificationMessage(db, {
        overrides: { scheduledSendAt: new Date(NOW + MINUTE_MS), status: 'deferred' },
      });

      expect(await messages(db)).toStrictEqual([
        {
          id: sameInstant.id,
          kind: 'test_message',
          status: 'deferred',
          createdAt: NOW,
          scheduledSendAt: NOW + MINUTE_MS,
          sentAt: null,
          lastFailureAt: null,
          lastFailureReason: null,
          discardReason: null,
        },
        {
          id: sent.id,
          kind: 'link_confirmation',
          status: 'sent',
          createdAt: NOW,
          scheduledSendAt: null,
          sentAt: NOW,
          lastFailureAt: null,
          lastFailureReason: null,
          discardReason: null,
        },
        {
          id: older.id,
          kind: 'alert',
          status: 'failed',
          createdAt: NOW - 10 * MINUTE_MS,
          scheduledSendAt: null,
          sentAt: null,
          lastFailureAt: NOW - MINUTE_MS,
          lastFailureReason: '429: Too Many Requests',
          discardReason: null,
        },
      ]);
    });

    it('[TEL-33] lists the messages of one status', async () => {
      await insertNotificationMessage(db);
      const discarded = await insertNotificationMessage(db, {
        overrides: { status: 'discarded', discardReason: 'unlinked' },
      });

      expect(await messages(db, { status: 'discarded' })).toMatchObject([
        { id: discarded.id, status: 'discarded', discardReason: 'unlinked' },
      ]);
    });
  });

  describe('botUsername', () => {
    let fake: FakeTelegram;

    beforeEach(() => {
      fake = createFakeTelegram();
    });

    it("[TEL-29] reads the bot's username for the deep link and the installation check", async () => {
      expect(await botUsername(db, { bot: fake, ctx: ctx() })).toStrictEqual({
        ok: true,
        value: 'egoscope_fake_bot',
      });
    });

    it('[TEL-29] says why the bot gave no username', async () => {
      fake.failNext('getMe', [{ kind: 'unauthorized' }]);

      expect(await botUsername(db, { bot: fake, ctx: ctx() })).toStrictEqual({
        ok: false,
        error: { kind: 'failed', error: { kind: 'unauthorized' } },
      });
    });
  });
});
