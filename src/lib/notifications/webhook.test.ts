import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, journalEntries, telegramLinks } from '@/lib/db';
import { createFakeTelegram, WEBHOOK_SETTINGS } from '@/lib/telegram';
import { DATABASE_TEST_TIMEOUT_MS, insertTelegramLink } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { Database } from '@/lib/db';
import type { CallContext, Chat, FakeTelegram, TelegramAccess } from '@/lib/telegram';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const NOW = toEpochMs(Date.UTC(2026, 10, 21, 9));
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
// The present link row: linked three days before the call, its last send and update the day before.
const LINKED_AT = NOW - 3 * DAY_MS;
const LAST_ACTIVITY_AT = NOW - DAY_MS;
const LAST_UPDATE_ID = 815_000_042;
// The deadline of the calls to the fake bot: a day, past every instant that a test moves to.
const CALL_BUDGET_MS = 86_400_000;
// The delay that Telegram asks for after a call: half a minute.
const RETRY_AFTER_MS = 30_000;
const APP_BASE_URL = 'https://egoscope.example.test';
const ADDRESS = `${APP_BASE_URL}/api/telegram/webhook`;
const OTHER_ADDRESS = 'https://elsewhere.example.test/api/telegram/webhook';
const SECRET = Buffer.alloc(32, 7).toString('base64url');
const OTHER_SECRET = Buffer.alloc(32, 9).toString('base64url');
const OWNER: Chat = { id: 700_000_101, type: 'private' };
const DELIVERY_FAILURE = 'Connection refused';
const REFUSAL = 'Bad Request: bad webhook: Failed to resolve host';
const WEBHOOK = { ok: true, value: { mode: 'webhook' } } as const;
const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;

async function load({ base = APP_BASE_URL, secret = SECRET } = {}) {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_telegram_webhook');
  vi.stubEnv('APP_BASE_URL', base);
  vi.stubEnv('TELEGRAM_WEBHOOK_SECRET', secret);
  const notifications = await import('.');
  const telegram = await import('@/lib/telegram');
  const { logger } = await import('@/lib/log');
  const spies = LOG_LEVELS.map((level) =>
    vi.spyOn(logger, level).mockImplementation(() => undefined),
  );
  return {
    notifications,
    telegram,
    logged: () => JSON.stringify(spies.map((spy) => spy.mock.calls)),
  };
}

const polling = (cause: Readonly<Record<string, unknown>>) => ({
  ok: true,
  value: { mode: 'polling', cause },
});
const failed = (kind: string) => ({ ok: false, error: { kind: 'failed', error: { kind } } });

describe('the Telegram webhook', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let fake: FakeTelegram;
  let access: TelegramAccess;
  let ctx: CallContext;
  let loaded: Awaited<ReturnType<typeof load>>;
  let restoreClock: () => void;

  const setClock = (at: number) => {
    restoreClock();
    restoreClock = installFakeClock(fixedClock(toEpochMs(at)));
  };
  const links = async () => db.select().from(telegramLinks);
  const register = async () => loaded.notifications.registerWebhook(db, access, ctx);
  const status = async () => loaded.notifications.webhookStatus(db, access, ctx);
  const held = async () => {
    const info = await fake.getWebhookInfo(ctx);
    return info.ok ? info.value : null;
  };
  /** Registers a webhook at `url` and has Telegram fail to deliver an update to it. */
  const failDeliveryTo = async (url: string, secretToken: string) => {
    await fake.setWebhook(ctx, { url, secretToken });
    fake.failWebhookDelivery(DELIVERY_FAILURE, fake.deliver(OWNER, 'Undelivered'));
  };
  /** A linked row whose every column differs from what a registration would write. */
  const linkWithMode = async (inboundMode: 'webhook' | 'polling') =>
    insertTelegramLink(db, {
      overrides: {
        inboundMode,
        rowVersion: 4,
        statusChangedAt: new Date(LINKED_AT),
        linkedAt: new Date(LINKED_AT),
        lastSuccessfulSendAt: new Date(LAST_ACTIVITY_AT),
        lastUpdateId: LAST_UPDATE_ID,
        lastUpdateAt: new Date(LAST_ACTIVITY_AT),
      },
    });

  beforeEach(async () => {
    vi.stubGlobal(PROCESS_FAKE, undefined);
    restoreClock = installFakeClock(fixedClock(NOW));
    onTestFinished(() => {
      restoreClock();
    });
    loaded = await load();
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    fake = createFakeTelegram();
    access = { ok: true, bot: fake };
    ctx = { deadline: toEpochMs(NOW + CALL_BUDGET_MS), signal: new AbortController().signal };
  }, DATABASE_TEST_TIMEOUT_MS);

  describe('registerWebhook', () => {
    it("[TRV-47] registers this installation's webhook with the secret token and the port's settings, and stores the webhook mode without moving row_version", async () => {
      const link = await linkWithMode('polling');

      expect(await register()).toStrictEqual(WEBHOOK);
      expect(await held()).toStrictEqual({
        url: ADDRESS,
        pendingUpdates: 0,
        lastError: null,
        maxConnections: 1,
        allowedUpdates: WEBHOOK_SETTINGS.allowedUpdates,
      });
      expect(WEBHOOK_SETTINGS.allowedUpdates).toStrictEqual(['message', 'my_chat_member']);
      expect([
        fake.verifyWebhookSecret(SECRET),
        fake.verifyWebhookSecret(OTHER_SECRET),
        loaded.logged().includes(SECRET),
      ]).toStrictEqual([true, false, false]);
      expect(await links()).toStrictEqual([{ ...link, inboundMode: 'webhook' }]);
    });

    it('[TRV-47] reads the delivery error before anything changes: polls when this webhook holds an undelivered update, deleting it and keeping the update for polling', async () => {
      await failDeliveryTo(ADDRESS, SECRET);
      setClock(NOW + MINUTE_MS);

      expect(await register()).toStrictEqual(
        polling({ kind: 'delivery_error', at: NOW, message: DELIVERY_FAILURE }),
      );
      expect(await held()).toMatchObject({ url: null, pendingUpdates: 1 });
      expect(await fake.getUpdates(ctx, { offset: null })).toMatchObject({
        ok: true,
        value: [{ kind: 'other', chat: OWNER }],
      });
      expect(await links()).toStrictEqual([
        {
          id: 1,
          status: 'not_linked',
          statusChangedAt: new Date(NOW + MINUTE_MS),
          chatId: null,
          linkedAt: null,
          lastSuccessfulSendAt: null,
          inboundMode: 'polling',
          lastUpdateId: null,
          lastUpdateAt: null,
          rowVersion: 1,
        },
      ]);
    });

    it('[TRV-47] registers the webhook again when its last error has no update waiting, since that error is over', async () => {
      await fake.setWebhook(ctx, { url: ADDRESS, secretToken: SECRET });
      fake.failWebhookDelivery(DELIVERY_FAILURE);
      const link = await linkWithMode('polling');

      expect(await register()).toStrictEqual(WEBHOOK);
      expect(await links()).toStrictEqual([{ ...link, inboundMode: 'webhook' }]);
    });

    it("[TRV-47] does not count the delivery error of another address's webhook, and registers this installation's, dropping the pending updates", async () => {
      await failDeliveryTo(OTHER_ADDRESS, OTHER_SECRET);
      const link = await linkWithMode('polling');

      expect(await register()).toStrictEqual(WEBHOOK);
      expect(await held()).toMatchObject({ url: ADDRESS, pendingUpdates: 0 });
      expect(fake.verifyWebhookSecret(SECRET)).toBe(true);
      expect(await links()).toStrictEqual([{ ...link, inboundMode: 'webhook' }]);
    });

    it("[TRV-47] deletes a webhook that Telegram refuses and polls, answering with Telegram's description", async () => {
      await fake.setWebhook(ctx, { url: ADDRESS, secretToken: SECRET });
      fake.refuseWebhooks(REFUSAL);
      const link = await linkWithMode('webhook');

      expect(await register()).toStrictEqual(
        polling({ kind: 'webhook_refused', description: REFUSAL }),
      );
      expect(await held()).toMatchObject({ url: null });
      expect(await links()).toStrictEqual([{ ...link, inboundMode: 'polling' }]);
    });

    it.each([
      ['APP_BASE_URL', 'APP_BASE_URL', { base: '' }],
      ['TELEGRAM_WEBHOOK_SECRET', 'TELEGRAM_WEBHOOK_SECRET', { secret: '' }],
      ['either variable', 'APP_BASE_URL', { base: '', secret: '' }],
    ] as const)(
      '[TRV-47] reads the webhook first without %s, changing nothing when the read fails, then deletes the webhook and polls, naming %s before a delivery error and never a value',
      async (_missing, variable, environment) => {
        loaded = await load(environment);
        await failDeliveryTo(ADDRESS, SECRET);
        const link = await linkWithMode('webhook');
        fake.failNext('getWebhookInfo', [{ kind: 'unreachable' }]);
        const unread = { answer: await register(), webhook: await held(), links: await links() };
        const read = { answer: await register(), webhook: await held(), links: await links() };

        expect([unread.answer, read.answer]).toStrictEqual([
          failed('unreachable'),
          polling({ kind: 'variable_missing', variable }),
        ]);
        expect([unread.webhook, read.webhook]).toMatchObject([
          { url: ADDRESS, pendingUpdates: 1 },
          { url: null, pendingUpdates: 1 },
        ]);
        expect([unread.links, read.links]).toStrictEqual([
          [link],
          [{ ...link, inboundMode: 'polling' }],
        ]);
        expect(JSON.stringify(read.answer) + loaded.logged()).not.toContain(SECRET);
      },
    );

    it('[TRV-47] calls nothing and writes nothing without a configured bot, and says so', async () => {
      access = loaded.telegram.telegram();

      expect(await register()).toStrictEqual({ ok: false, error: { kind: 'not_configured' } });
      expect(await links()).toStrictEqual([]);
    });

    it('[TRV-47] answers a failed read or registration and leaves the mode and the webhook as they were, creating the row only once Telegram confirms the webhook', async () => {
      fake.failNext('getWebhookInfo', [{ kind: 'unreachable' }]);
      fake.failNext('setWebhook', [{ kind: 'unauthorized' }]);

      const unread = { answer: await register(), webhook: await held() };
      const unregistered = {
        answer: await register(),
        webhook: await held(),
        links: await links(),
      };
      setClock(NOW + MINUTE_MS);
      const registered = await register();

      expect([unread.answer, unregistered.answer, registered]).toStrictEqual([
        failed('unreachable'),
        failed('unauthorized'),
        WEBHOOK,
      ]);
      expect([unread.webhook, unregistered.webhook]).toMatchObject([{ url: null }, { url: null }]);
      expect(unregistered.links).toStrictEqual([]);
      expect(await links()).toStrictEqual([
        {
          id: 1,
          status: 'not_linked',
          statusChangedAt: new Date(NOW + MINUTE_MS),
          chatId: null,
          linkedAt: null,
          lastSuccessfulSendAt: null,
          inboundMode: 'webhook',
          lastUpdateId: null,
          lastUpdateAt: null,
          rowVersion: 1,
        },
      ]);
    });

    it('[TRV-47] keeps the polling mode when the registration fails', async () => {
      const link = await linkWithMode('polling');
      fake.failNext('setWebhook', [{ kind: 'unreachable' }]);

      expect(await register()).toStrictEqual(failed('unreachable'));
      expect(await links()).toStrictEqual([link]);
    });

    it('[TRV-47] keeps the webhook mode when the deletion fails after a refusal, a counted delivery error or a missing variable', async () => {
      const link = await linkWithMode('webhook');
      fake.refuseWebhooks(REFUSAL);
      fake.failNext('deleteWebhook', [{ kind: 'unreachable' }]);
      const afterRefusal = await register();
      fake.refuseWebhooks(null);
      await failDeliveryTo(ADDRESS, SECRET);
      fake.failNext('deleteWebhook', [{ kind: 'unauthorized' }]);
      const afterDeliveryError = await register();
      loaded = await load({ secret: '' });
      fake.failNext('deleteWebhook', [{ kind: 'bot_deactivated' }]);
      const afterMissingSecret = await register();

      expect([afterRefusal, afterDeliveryError, afterMissingSecret]).toStrictEqual([
        failed('unreachable'),
        failed('unauthorized'),
        failed('bot_deactivated'),
      ]);
      expect(await held()).toMatchObject({ url: ADDRESS, pendingUpdates: 1 });
      expect(await links()).toStrictEqual([link]);
    });

    it.each([
      ['a polling row', 'polling'],
      ['no row', null],
    ] as const)(
      '[TRV-47] leaves %s as it was when the deletion fails after a refusal, a counted delivery error or a missing variable',
      async (_start, mode) => {
        const link = mode === null ? null : await linkWithMode(mode);
        const kept = link === null ? [] : [link];
        fake.refuseWebhooks(REFUSAL);
        fake.failNext('deleteWebhook', [{ kind: 'unreachable' }]);
        const afterRefusal = { answer: await register(), links: await links() };
        fake.refuseWebhooks(null);
        await failDeliveryTo(ADDRESS, SECRET);
        fake.failNext('deleteWebhook', [{ kind: 'unauthorized' }]);
        const afterDeliveryError = { answer: await register(), links: await links() };
        loaded = await load({ secret: '' });
        fake.failNext('deleteWebhook', [{ kind: 'bot_deactivated' }]);
        const afterMissingSecret = { answer: await register(), links: await links() };

        expect([afterRefusal, afterDeliveryError, afterMissingSecret]).toStrictEqual([
          { answer: failed('unreachable'), links: kept },
          { answer: failed('unauthorized'), links: kept },
          { answer: failed('bot_deactivated'), links: kept },
        ]);
        expect(await held()).toMatchObject({ url: ADDRESS, pendingUpdates: 1 });
      },
    );

    it('[TRV-04] asks within the quota of Telegram and changes nothing while it is held back', async () => {
      const link = await linkWithMode('webhook');
      fake.refuseWebhooks(REFUSAL);
      fake.failNext('getWebhookInfo', [{ kind: 'rate_limited', retryAfterMs: RETRY_AFTER_MS }]);
      const limited = await register();
      const deferred = await register();

      expect([limited, deferred]).toStrictEqual([
        {
          ok: false,
          error: { kind: 'failed', error: { kind: 'rate_limited', retryAfterMs: RETRY_AFTER_MS } },
        },
        { ok: false, error: { kind: 'deferred', availableAt: NOW + RETRY_AFTER_MS } },
      ]);
      expect(await links()).toStrictEqual([link]);
    });

    it.each([
      ['setWebhook', undefined],
      ['deleteWebhook', REFUSAL],
    ] as const)(
      '[TRV-04] asks %s within the quota of Telegram, which then holds back the next registration',
      async (step, refusal) => {
        const link = await linkWithMode('polling');
        fake.refuseWebhooks(refusal ?? null);
        fake.failNext(step, [{ kind: 'rate_limited', retryAfterMs: RETRY_AFTER_MS }]);
        const limited = await register();
        const deferred = await register();

        expect([limited, deferred]).toStrictEqual([
          {
            ok: false,
            error: {
              kind: 'failed',
              error: { kind: 'rate_limited', retryAfterMs: RETRY_AFTER_MS },
            },
          },
          { ok: false, error: { kind: 'deferred', availableAt: NOW + RETRY_AFTER_MS } },
        ]);
        expect(await held()).toMatchObject({ url: null });
        expect(await links()).toStrictEqual([link]);
      },
    );

    it.each<{
      call: string;
      prepare: (fail: FakeTelegram) => Promise<void>;
      answer: () => Promise<unknown>;
      returns: object;
    }>([
      {
        call: 'the read of the registration',
        prepare: async (bot) => {
          await Promise.resolve();
          bot.failNext('getWebhookInfo', [{ kind: 'unreachable' }]);
        },
        answer: register,
        returns: failed('unreachable'),
      },
      {
        call: 'the read of the status',
        prepare: async (bot) => {
          await Promise.resolve();
          bot.failNext('getWebhookInfo', [{ kind: 'unreachable' }]);
        },
        answer: status,
        returns: { mode: 'webhook', lastError: failed('unreachable') },
      },
      {
        call: 'the deletion that falls back to polling',
        prepare: async (bot) => {
          loaded = await load({ base: '' });
          bot.failNext('deleteWebhook', [{ kind: 'unreachable' }]);
        },
        answer: register,
        returns: failed('unreachable'),
      },
      {
        call: 'the registration',
        prepare: async (bot) => {
          await Promise.resolve();
          bot.failNext('setWebhook', [{ kind: 'unreachable' }]);
        },
        answer: register,
        returns: failed('unreachable'),
      },
    ])(
      '[CL-TRV-31] writes no journal entry for $call when it fails, the installation check answering the owner itself',
      async ({ prepare, answer, returns }) => {
        await prepare(fake);

        expect(await answer()).toStrictEqual(returns);
        expect(await db.select().from(journalEntries)).toStrictEqual([]);
      },
    );

    it('keeps the stored mode through a later link', async () => {
      fake.refuseWebhooks(REFUSAL);
      await register();
      const started = await loaded.notifications.startLinking(db, { bot: fake, ctx });

      expect(started.ok).toBe(true);
      expect(await links()).toMatchObject([
        { status: 'awaiting_confirmation', inboundMode: 'polling' },
      ]);
    });
  });

  describe('webhookStatus', () => {
    it('[TRV-47] answers the default mode before any link row, then the stored one, with no error while Telegram reports none', async () => {
      const before = await status();
      await linkWithMode('polling');

      expect([before, await status()]).toStrictEqual([
        { mode: 'webhook', lastError: { ok: true, value: null } },
        { mode: 'polling', lastError: { ok: true, value: null } },
      ]);
    });

    it('[TRV-47] says that the last error counts while this webhook holds an undelivered update, and not once none waits', async () => {
      await failDeliveryTo(ADDRESS, SECRET);
      const counting = await status();
      await fake.setWebhook(ctx, { url: ADDRESS, secretToken: SECRET });

      expect([counting, await status()]).toStrictEqual([
        {
          mode: 'webhook',
          lastError: { ok: true, value: { at: NOW, message: DELIVERY_FAILURE, isCounted: true } },
        },
        {
          mode: 'webhook',
          lastError: { ok: true, value: { at: NOW, message: DELIVERY_FAILURE, isCounted: false } },
        },
      ]);
    });

    it("[TRV-47] does not count the error of another address's webhook, nor one while no webhook is held without APP_BASE_URL", async () => {
      await failDeliveryTo(OTHER_ADDRESS, OTHER_SECRET);
      const otherAddress = await status();
      loaded = await load({ base: '' });
      fake = createFakeTelegram();
      access = { ok: true, bot: fake };
      fake.deliver(OWNER, 'Waiting for polling');
      fake.failWebhookDelivery(DELIVERY_FAILURE);

      expect(await held()).toMatchObject({ url: null, pendingUpdates: 1 });
      expect([otherAddress, await status()]).toStrictEqual([
        {
          mode: 'webhook',
          lastError: { ok: true, value: { at: NOW, message: DELIVERY_FAILURE, isCounted: false } },
        },
        {
          mode: 'webhook',
          lastError: { ok: true, value: { at: NOW, message: DELIVERY_FAILURE, isCounted: false } },
        },
      ]);
    });

    it('[TRV-47] answers the stored mode with the reason in place of the error when Telegram cannot be asked', async () => {
      await linkWithMode('polling');
      fake.failNext('getWebhookInfo', [{ kind: 'unauthorized' }]);
      const callFailed = await status();
      access = loaded.telegram.telegram();

      expect([callFailed, await status()]).toStrictEqual([
        { mode: 'polling', lastError: failed('unauthorized') },
        { mode: 'polling', lastError: { ok: false, error: { kind: 'not_configured' } } },
      ]);
    });
  });
});
