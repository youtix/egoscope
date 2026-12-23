import { createHmac, randomBytes } from 'node:crypto';

import { asc, eq, like } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  journalEntries,
  journalTechnicalDetails,
  notificationDailyCounts,
  notificationMessages,
  parameterOverrides,
  quotaUsage,
  telegramLinks,
} from '@/lib/db';
import { createFakeTelegram } from '@/lib/telegram';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertLinkCode,
  insertNotificationMessage,
  insertTelegramLink,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { BotCall } from './queries';
import type { Database } from '@/lib/db';
import type { Chat, FakeTelegram } from '@/lib/telegram';

// The messages of the link, driven through the linking as the owner meets them: the
// confirmation to the chat that confirms, the notice to the chat it replaces (TEL-29, TEL-30).

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const NOW = toEpochMs(Date.UTC(2026, 10, 21, 9));
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
// The deadline of the calls to the fake bot: a day, past every instant that a test moves to.
const CALL_BUDGET_MS = 86_400_000;
const SECRET_KEY = randomBytes(32);
const APP_BASE_URL = 'https://egoscope.example.test';
// A delay well past the second that the notice waits for at most, so that a slow runner,
// whose clock moves on between the refusal and the notice, never brings it within that second.
const PAST_THE_WAIT_MS = 5000;
const DAILY_CAP = 3;
// The one limit of Telegram that the owner enters, one fixed window a second (telegram sheet).
const TELEGRAM_LIMIT = 'quotas.telegram.messagesPerSecond';
// A zone fourteen hours ahead of UTC, where the owner's day is another one than UTC's.
const AHEAD_ZONE = 'Pacific/Kiritimati';
const OWNER: Chat = { id: 700_000_101, type: 'private' };
const NEW_PHONE: Chat = { id: 700_000_202, type: 'private' };
const CONFIRMATION = [
  '<b>Egoscope · Telegram linked</b>',
  'Egoscope is linked to this chat.',
  'You will receive here the notifications turned on in settings. Nothing is done from Telegram: each message links to the app.',
  `<a href="${APP_BASE_URL}/settings/notifications">Open the notification settings</a>`,
];
const NOTICE = [
  '<b>Egoscope · Telegram not linked</b>',
  'This chat is no longer linked to Egoscope',
];

const hmac = (value: string) => createHmac('sha256', SECRET_KEY).update(value).digest('hex');
const linesOf = (text = '') => text.split('\n');
const ALONE = { ok: true, value: { replacedChat: null } };
const ABSENT = { status: 'not_linked', chatId: null, linkedAt: null } as const;
const firstLines = (inbox: readonly { text: string }[]) =>
  inbox.map(({ text }) => linesOf(text)[0]);
/** A clock that runs from `at` at the pace of the machine's, for a wait that the code makes. */
const runningClock = (at: number) => {
  const startedAt = performance.now();
  return { now: () => toEpochMs(at + Math.floor(performance.now() - startedAt)) };
};
/** The inbound filter of the linked chat `chat`, with no pending code. */
const filterOf = (chat: Chat) => ({
  ok: true,
  filter: { linkedChat: hmac(String(chat.id)), pendingCode: null },
});

/** The module and the wake plan, over a fresh fake of the runtime cache. */
async function load({ appAddress = true } = {}) {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_telegram_link_messages');
  vi.stubEnv('APP_BASE_URL', appAddress ? APP_BASE_URL : '');
  vi.stubEnv('TELEGRAM_WEBHOOK_SECRET', SECRET_KEY.toString('base64url'));
  return { notifications: await import('.'), wakePlan: await import('@/lib/wake-plan') };
}

describe('the messages of the Telegram link', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let fake: FakeTelegram;
  let bot: BotCall;
  let loaded: Awaited<ReturnType<typeof load>>;
  let restoreClock: () => void;

  const setClock = (at: number) => {
    restoreClock();
    restoreClock = installFakeClock(fixedClock(toEpochMs(at)));
  };
  const setRunningClock = (at: number) => {
    restoreClock();
    restoreClock = installFakeClock(runningClock(at));
  };
  const setParam = async (
    parameterKey: (typeof parameterOverrides.$inferInsert)['parameterKey'],
    value: unknown,
  ) => db.insert(parameterOverrides).values({ parameterKey, value });
  const dailyCounts = async () =>
    db
      .select({
        capDay: notificationDailyCounts.capDay,
        sentCount: notificationDailyCounts.sentCount,
      })
      .from(notificationDailyCounts);
  const telegramUsage = async () =>
    db
      .select({
        limitKey: quotaUsage.limitKey,
        periodStartAt: quotaUsage.periodStartAt,
        used: quotaUsage.used,
      })
      .from(quotaUsage)
      .where(like(quotaUsage.limitKey, 'quotas.telegram.%'));
  const link = async () => db.select().from(telegramLinks);
  const messageRows = async () =>
    db.select().from(notificationMessages).orderBy(asc(notificationMessages.id));
  const notices = async () => {
    const rows = await messageRows();
    return rows.filter((row) => row.kind === 'chat_unlinked_notice');
  };
  /** The entries of the failed calls of the bot, with their technical details. */
  const failedCalls = async () =>
    db
      .select({
        messageKey: journalEntries.messageKey,
        category: journalEntries.category,
        level: journalEntries.level,
        messageParams: journalEntries.messageParams,
        details: journalTechnicalDetails.details,
      })
      .from(journalEntries)
      .innerJoin(
        journalTechnicalDetails,
        eq(journalTechnicalDetails.journalEntryId, journalEntries.id),
      )
      .where(eq(journalEntries.messageKey, 'service_call_failed'))
      .orderBy(asc(journalEntries.id));
  const filter = async () => loaded.wakePlan.readInboundFilter();
  const confirm = async (chat: Chat, code: string) =>
    loaded.notifications.confirmChatLink(db, bot, { chat, code });
  const start = async () => {
    const started = await loaded.notifications.startLinking(db, bot);
    if (!started.ok) {
      throw new Error('The test expected a code.');
    }
    return started.value;
  };
  /** Links `chat`, which first writes to the bot, through a code of its own. */
  const linkChat = async (chat: Chat) => {
    fake.deliver(chat, '/start');
    const { code } = await start();
    return confirm(chat, code);
  };

  beforeEach(async () => {
    vi.stubGlobal(PROCESS_FAKE, undefined);
    restoreClock = installFakeClock(fixedClock(NOW));
    onTestFinished(() => {
      restoreClock();
    });
    for (const level of ['debug', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, level).mockImplementation(() => undefined);
    }
    loaded = await load();
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    fake = createFakeTelegram();
    const ctx = { deadline: toEpochMs(NOW + CALL_BUDGET_MS), signal: new AbortController().signal };
    bot = { bot: fake, ctx };
  }, DATABASE_TEST_TIMEOUT_MS);

  describe('the link confirmation', () => {
    it('[TEL-29] [CL-TEL-07] leaves a confirmation that fails to send for the delivery, the chat linked all the same', async () => {
      fake.deliver(OWNER, '/start');
      const { code } = await start();
      fake.failNext('sendMessage', [{ kind: 'unreachable' }]);

      expect(await confirm(OWNER, code)).toStrictEqual(ALONE);
      expect(await link()).toMatchObject([
        { status: 'linked', chatId: OWNER.id, lastSuccessfulSendAt: null },
      ]);
      expect(await messageRows()).toMatchObject([
        { kind: 'link_confirmation', status: 'to_send', sentAt: null, text: null, chatId: null },
      ]);
    });

    it('[TRV-41] [TEL-29] journals the call of a confirmation that fails to send, which the delivery will try again', async () => {
      fake.deliver(OWNER, '/start');
      const { code } = await start();
      fake.failNext('sendMessage', [{ kind: 'unreachable' }]);

      await confirm(OWNER, code);

      expect(await failedCalls()).toStrictEqual([
        {
          messageKey: 'service_call_failed',
          category: 'service_failure',
          level: 'warning',
          messageParams: { service: 'notifications' },
          details: { service: 'notifications', errorCode: 'unreachable' },
        },
      ]);
      expect(await messageRows()).toMatchObject([{ kind: 'link_confirmation', status: 'to_send' }]);
    });

    it('[TEL-29] leaves the confirmation for the delivery while the app has no address to link to', async () => {
      loaded = await load({ appAddress: false });

      await linkChat(OWNER);

      expect(fake.inbox(OWNER.id)).toStrictEqual([]);
      expect(await messageRows()).toMatchObject([{ kind: 'link_confirmation', status: 'to_send' }]);
    });

    it('[TEL-30] [CL-TEL-20] keeps the confirmation discarded and the link empty when the owner unlinks while it is sent', async () => {
      fake.deliver(OWNER, '/start');
      const { code } = await start();
      const send = fake.sendMessage;
      vi.spyOn(fake, 'sendMessage').mockImplementation(async (ctx, request) => {
        await loaded.notifications.unlink(db);
        return send(ctx, request);
      });

      expect(await confirm(OWNER, code)).toStrictEqual(ALONE);
      expect(await messageRows()).toMatchObject([
        { kind: 'link_confirmation', status: 'discarded', discardReason: 'unlinked', chatId: null },
      ]);
      expect(await link()).toMatchObject([{ ...ABSENT, lastSuccessfulSendAt: null }]);
    });

    it('[TEL-29] makes only its own confirmation sent, an earlier one left to send for the delivery', async () => {
      fake.failNext('sendMessage', [{ kind: 'unreachable' }]);
      await linkChat(OWNER);

      await linkChat(OWNER);

      const [received] = fake.inbox(OWNER.id);
      const rows = await messageRows();
      expect(rows.map((row) => [row.kind, row.status, row.telegramMessageId])).toStrictEqual([
        ['link_confirmation', 'to_send', null],
        ['link_confirmation', 'sent', received?.messageId],
      ]);
    });
  });

  describe('the notice to the replaced chat', () => {
    it('[TEL-30] [CL-TEL-20] links the new chat, tells the old one it is no longer linked, and keeps the pending messages for the new one', async () => {
      await linkChat(OWNER);
      const pending = await insertNotificationMessage(db, { overrides: { kind: 'alert' } });
      const confirmed = await linkChat(NEW_PHONE);

      expect(confirmed).toStrictEqual({ ok: true, value: { replacedChat: OWNER.id } });

      const [, notice] = fake.inbox(OWNER.id);
      const [confirmation] = fake.inbox(NEW_PHONE.id);
      expect([linesOf(notice?.text), linesOf(confirmation?.text)]).toStrictEqual([
        NOTICE,
        CONFIRMATION,
      ]);
      const sentNotice = { status: 'sent', chatId: OWNER.id, text: notice?.text };
      const rows = await messageRows();
      expect({
        link: await link(),
        pending: rows.filter((row) => row.id === pending.id),
        notices: await notices(),
      }).toMatchObject({
        link: [{ status: 'linked', chatId: NEW_PHONE.id }],
        pending: [{ status: 'to_send' }],
        notices: [{ ...sentNotice, telegramMessageId: notice?.messageId }],
      });
      expect(await filter()).toStrictEqual(filterOf(NEW_PHONE));
    });

    it('[TEL-30] sends no notice when the linked chat confirms again', async () => {
      await linkChat(OWNER);

      expect(await linkChat(OWNER)).toStrictEqual(ALONE);
      const inbox = fake.inbox(OWNER.id);
      expect(firstLines(inbox)).toStrictEqual([CONFIRMATION[0], CONFIRMATION[0]]);
      const rows = await messageRows();
      expect(rows.map((row) => [row.kind, row.status, row.telegramMessageId])).toStrictEqual(
        inbox.map(({ messageId }) => ['link_confirmation', 'sent', messageId]),
      );
    });

    it('[TEL-30] [TEL-37] sends no notice to a chat whose link broke while a code was pending', async () => {
      await insertTelegramLink(db, { overrides: { status: 'broken', chatId: OWNER.id } });
      await insertLinkCode(db, { code: 'pending-code' });
      fake.deliver(OWNER, '/start');
      fake.deliver(NEW_PHONE, '/start');

      expect(await confirm(NEW_PHONE, 'pending-code')).toStrictEqual(ALONE);
      expect(await link()).toMatchObject([{ status: 'linked', chatId: NEW_PHONE.id }]);
      expect(fake.inbox(OWNER.id)).toStrictEqual([]);
    });

    it('[TEL-30] discards the notice that Telegram refuses, never leaving it for the new chat', async () => {
      await linkChat(OWNER);
      fake.block(OWNER);

      await linkChat(NEW_PHONE);

      expect(await notices()).toMatchObject([
        { status: 'discarded', discardReason: 'unlinked', chatId: null, text: null },
      ]);
      expect(fake.inbox(NEW_PHONE.id)).toHaveLength(1);
    });

    it('[TEL-30] [TRV-04] sends the notice after the second that the confirmation took, with the quota of one message a second', async () => {
      await setParam('quotas.telegram.messagesPerSecond', 1);
      await linkChat(OWNER);
      setRunningClock(NOW + MINUTE_MS);

      await linkChat(NEW_PHONE);

      expect(firstLines(fake.inbox(OWNER.id))).toStrictEqual([CONFIRMATION[0], NOTICE[0]]);
      expect(firstLines(fake.inbox(NEW_PHONE.id))).toStrictEqual([CONFIRMATION[0]]);
      expect(await notices()).toMatchObject([{ status: 'sent', chatId: OWNER.id }]);
    });

    it('[TEL-30] discards, without waiting for it, the notice that the quota holds back past a second', async () => {
      await linkChat(OWNER);
      setRunningClock(NOW + MINUTE_MS);
      fake.failNext('sendMessage', [{ kind: 'rate_limited', retryAfterMs: PAST_THE_WAIT_MS }]);

      await linkChat(NEW_PHONE);

      expect(fake.inbox(OWNER.id)).toHaveLength(1);
      expect(await notices()).toMatchObject([
        { status: 'discarded', discardReason: 'unlinked', chatId: null },
      ]);
    });

    it('[TEL-16] [TEL-25] writes and sends no notice while the master switch is off, the confirmations sent all the same', async () => {
      await setParam('notifications.enabled', false);
      await linkChat(OWNER);

      await linkChat(NEW_PHONE);

      expect(firstLines(fake.inbox(OWNER.id))).toStrictEqual([CONFIRMATION[0]]);
      expect(firstLines(fake.inbox(NEW_PHONE.id))).toStrictEqual([CONFIRMATION[0]]);
      expect(await notices()).toStrictEqual([]);
    });

    it("[TEL-22] [CL-TEL-07] counts the sent notice once toward the owner's day, and the confirmations never", async () => {
      await setParam('display.timeZone', AHEAD_ZONE);
      setClock(NOW + 12 * HOUR_MS);
      await linkChat(OWNER);

      await linkChat(NEW_PHONE);

      expect(await notices()).toMatchObject([{ status: 'sent' }]);
      expect(await dailyCounts()).toStrictEqual([{ capDay: '2026-11-22', sentCount: 1 }]);
    });

    it.each([
      {
        title:
          'below the daily cap, sends the notice and counts it, toward the quota of Telegram too',
        sentCount: DAILY_CAP - 1,
        status: 'sent',
        oldChatMessages: 2,
        telegramMessages: 3,
      },
      {
        title:
          'at the daily cap, discards the notice unsent and uncounted, at no cost to the quota of Telegram',
        sentCount: DAILY_CAP,
        status: 'discarded',
        oldChatMessages: 1,
        telegramMessages: 2,
      },
    ] as const)(
      '[TEL-22] [TRV-03] [CL-TEL-07] $title',
      async ({ sentCount, status, oldChatMessages, telegramMessages }) => {
        await setParam('notifications.dailyCap', DAILY_CAP);
        await db.insert(notificationDailyCounts).values({ capDay: '2026-11-21', sentCount });
        await linkChat(OWNER);

        await linkChat(NEW_PHONE);

        const discardReason = status === 'sent' ? null : 'daily_cap';
        expect(await notices()).toMatchObject([{ status, discardReason }]);
        expect(fake.inbox(OWNER.id)).toHaveLength(oldChatMessages);
        expect(firstLines(fake.inbox(NEW_PHONE.id))).toStrictEqual([CONFIRMATION[0]]);
        expect(await dailyCounts()).toStrictEqual([{ capDay: '2026-11-21', sentCount: DAILY_CAP }]);
        // Every call of the test falls in the second of NOW, the one window of the limit.
        expect(await telegramUsage()).toStrictEqual([
          { limitKey: TELEGRAM_LIMIT, periodStartAt: new Date(NOW), used: telegramMessages },
        ]);
      },
    );
  });
});
