import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestDatabase, journalEntries, journalTechnicalDetails } from '@/lib/db';
import { list } from '@/lib/journal';
import { createFakeTelegram } from '@/lib/telegram';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertLinkCode,
  insertNotificationMessage,
  insertTelegramLink,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import {
  botUsername,
  callBot,
  callBotForOwner,
  failedCount,
  linkStatus,
  messages,
} from './queries';

import type { Database } from '@/lib/db';
import type { Chat, FakeTelegram, TelegramError } from '@/lib/telegram';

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
const CHAT: Chat = { id: CHAT_ID, type: 'private' };
const PAGE_SIZE = 20;
const FAILED_CALL = {
  messageKey: 'service_call_failed',
  category: 'service_failure',
  level: 'warning',
  messageParams: { service: 'notifications' },
};
const FAILED_CALL_SENTENCE =
  'A call to the notification service failed. The work that needs it is kept and tried again later; nothing is lost. What to do: nothing if it happens once; if it lasts, an incident opens and says what to do.';
const TOKEN_MARKER = 'marker-bot-token-value-5c2e84';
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

  /** Every entry of the journal, oldest first, with its technical details. */
  const journalRows = async () =>
    db
      .select({
        messageKey: journalEntries.messageKey,
        category: journalEntries.category,
        level: journalEntries.level,
        messageParams: journalEntries.messageParams,
        details: journalTechnicalDetails.details,
      })
      .from(journalEntries)
      .leftJoin(
        journalTechnicalDetails,
        eq(journalTechnicalDetails.journalEntryId, journalEntries.id),
      )
      .orderBy(asc(journalEntries.id));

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

  describe('callBot', () => {
    let fake: FakeTelegram;

    beforeEach(() => {
      fake = createFakeTelegram();
      fake.deliver(CHAT, '/start');
    });

    const send = async (make: typeof callBot = callBot, context = ctx()) =>
      make(db, 1, async () => fake.sendMessage(context, { chat: CHAT_ID, text: 'Hello' }));

    it.each<'unreachable' | 'timeout' | 'unauthorized' | 'bot_deactivated'>([
      'unreachable',
      'timeout',
      'unauthorized',
      'bot_deactivated',
    ])(
      '[TRV-41] [TRV-44] journals one failed call that answers %s, with the service and the error kind alone, and returns the failure unchanged',
      async (kind) => {
        fake.failNext('sendMessage', [{ kind }]);

        expect(await send()).toStrictEqual({
          ok: false,
          error: { kind: 'failed', error: { kind } },
        });
        expect(await journalRows()).toStrictEqual([
          { ...FAILED_CALL, details: { service: 'notifications', errorCode: kind } },
        ]);
      },
    );

    it('[TRV-41] journals each failed call', async () => {
      fake.failNext('sendMessage', [{ kind: 'unreachable' }, { kind: 'timeout' }]);
      await send();
      await send();

      const rows = await journalRows();

      expect(rows.map(({ details }) => details)).toStrictEqual([
        { service: 'notifications', errorCode: 'unreachable' },
        { service: 'notifications', errorCode: 'timeout' },
      ]);
    });

    it('[TRV-41] [CL-TRV-10] shows the entry in the journal as the sentence of the catalog, naming the notification service', async () => {
      fake.failNext('sendMessage', [{ kind: 'unreachable' }]);
      await send();
      const page = await list(db, { timeZone: 'Europe/Paris', pageSize: PAGE_SIZE });

      expect(page.entries.map(({ messageKey, text }) => ({ messageKey, text }))).toStrictEqual([
        { messageKey: 'service_call_failed', text: FAILED_CALL_SENTENCE },
      ]);
    });

    it.each<{ what: string; run: () => Promise<unknown>; returns: object }>([
      {
        what: 'a call that succeeded',
        run: send,
        returns: { ok: true },
      },
      ...(
        ['blocked', 'chat_not_found', 'too_long', 'delete_refused', 'webhook_conflict'] as const
      ).map((kind) => ({
        what: `a call that answers ${kind}`,
        run: async () => {
          fake.failNext('sendMessage', [{ kind }]);
          return send();
        },
        returns: { ok: false, error: { kind: 'failed', error: { kind } } },
      })),
      {
        what: 'a call that answers rate_limited, a refusal for quota',
        run: async () => {
          fake.failNext('sendMessage', [{ kind: 'rate_limited', retryAfterMs: MINUTE_MS }]);
          return send();
        },
        returns: { ok: false, error: { kind: 'failed', error: { kind: 'rate_limited' } } },
      },
      {
        what: 'a call that the quota guard deferred after a refusal, which was not made',
        run: async () => {
          fake.failNext('sendMessage', [{ kind: 'rate_limited', retryAfterMs: MINUTE_MS }]);
          await send();
          fake.failNext('sendMessage', [{ kind: 'unreachable' }]);
          return send();
        },
        returns: { ok: false, error: { kind: 'deferred', availableAt: NOW + MINUTE_MS } },
      },
    ])('[CL-TRV-31] writes no entry for $what', async ({ run, returns }) => {
      expect(await run()).toMatchObject(returns);
      const rows = await journalRows();

      expect(rows.filter(({ messageKey }) => messageKey === FAILED_CALL.messageKey)).toStrictEqual(
        [],
      );
    });

    it('[TRV-41] [CL-TRV-31] writes no entry for an interrupted call, and one for the same call that a slow service fails', async () => {
      const gone = await send(callBot, { ...ctx(), signal: AbortSignal.abort() });
      const late = await send(callBot, { ...ctx(), deadline: NOW });
      fake.failNext('sendMessage', [{ kind: 'aborted' }, { kind: 'timeout' }]);
      const stopped = await send();
      const afterInterrupted = await journalRows();
      const slow = await send();
      const interrupted = { ok: false, error: { kind: 'failed', error: { kind: 'aborted' } } };

      expect([gone, late, stopped]).toStrictEqual([interrupted, interrupted, interrupted]);
      expect(afterInterrupted).toStrictEqual([]);
      expect(slow).toStrictEqual({
        ok: false,
        error: { kind: 'failed', error: { kind: 'timeout' } },
      });
      expect(await journalRows()).toStrictEqual([
        { ...FAILED_CALL, details: { service: 'notifications', errorCode: 'timeout' } },
      ]);
    });

    it('[TRV-41] [CL-TRV-31] writes no entry for a call that answers the owner at once, and one for the same call that keeps work', async () => {
      fake.failNext('sendMessage', [{ kind: 'unreachable' }, { kind: 'unreachable' }]);
      const answering = await send(callBotForOwner);
      const afterAnswering = await journalRows();
      const keeping = await send();

      expect([answering, keeping]).toStrictEqual([
        { ok: false, error: { kind: 'failed', error: { kind: 'unreachable' } } },
        { ok: false, error: { kind: 'failed', error: { kind: 'unreachable' } } },
      ]);
      expect(afterAnswering).toStrictEqual([]);
      expect(await journalRows()).toStrictEqual([
        { ...FAILED_CALL, details: { service: 'notifications', errorCode: 'unreachable' } },
      ]);
    });

    it('[TRV-44] [TRV-64] keeps the bot token out of the entry, its sentence and its details, even from an error that carries it', async () => {
      vi.resetModules();
      vi.stubEnv('TELEGRAM_BOT_TOKEN', TOKEN_MARKER);
      const fresh = await import('./queries');
      const leaking = { kind: 'unreachable' as const, detail: `/bot${TOKEN_MARKER}/sendMessage` };
      const error: TelegramError = leaking;

      const result = await fresh.callBot(db, 1, async () => {
        await Promise.resolve();
        return { ok: false as const, error, call: { httpRequests: 1, messages: 0 } };
      });
      const page = await list(db, {
        timeZone: 'Europe/Paris',
        pageSize: PAGE_SIZE,
        withTechnicalDetails: true,
      });
      const rows = await journalRows();

      expect(result).toStrictEqual({ ok: false, error: { kind: 'failed', error } });
      expect(rows).toStrictEqual([
        { ...FAILED_CALL, details: { service: 'notifications', errorCode: 'unreachable' } },
      ]);
      expect(page.entries).toHaveLength(1);
      expect(JSON.stringify([rows, page.entries])).not.toContain(TOKEN_MARKER);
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

    it('[CL-TRV-31] writes no entry when the read of the name fails, since it answers the owner at once', async () => {
      fake.failNext('getMe', [{ kind: 'timeout' }]);

      expect(await botUsername(db, { bot: fake, ctx: ctx() })).toStrictEqual({
        ok: false,
        error: { kind: 'failed', error: { kind: 'timeout' } },
      });
      expect(await journalRows()).toStrictEqual([]);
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
