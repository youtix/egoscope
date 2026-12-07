import { createHash, createHmac, randomBytes } from 'node:crypto';

import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  incidents,
  journalEntries,
  notificationDailyCounts,
  notificationMessages,
  parameterOverrides,
  telegramLinkCodes,
  telegramLinks,
} from '@/lib/db';
import { open } from '@/lib/incidents';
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

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const NOW = toEpochMs(Date.UTC(2026, 10, 21, 9));
const MINUTE_MS = 60_000;
const VALIDITY_MS = 15 * MINUTE_MS;
// The deadline of the calls to the fake bot: a day, past every instant that a test moves to.
const CALL_BUDGET_MS = 86_400_000;
const SECRET_KEY = randomBytes(32);
const APP_BASE_URL = 'https://egoscope.example.test';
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
// A wake plan that a pass left: only the purge is due.
const PLAN = { computedAt: NOW, entries: [{ task: 'purge', dueAt: NOW }], probes: [] } as const;
const FAILED = {
  status: 'failed',
  attemptCount: 1,
  firstFailureAt: new Date(NOW),
  lastFailureAt: new Date(NOW),
  lastFailureKind: 'temporary',
} as const;

const sha256 = (code: string) => new Uint8Array(createHash('sha256').update(code).digest());
const hmac = (value: string) => createHmac('sha256', SECRET_KEY).update(value).digest('hex');
const linesOf = (text = '') => text.split('\n');
const ALONE = { ok: true, value: { replacedChat: null } };
const ABSENT = { status: 'not_linked', chatId: null, linkedAt: null } as const;
const refusal = (kind: string) => ({ ok: false, error: { kind } });
const discardedEntry = (category: string, objectId: number) => ({
  key: 'telegram_message_discarded',
  params: { category },
  objectId,
});
/** The inbound filter of the linked chat `chat` and the pending `code`. */
const filterOf = (chat: Chat | null, code: string | null) => ({
  ok: true,
  filter: {
    linkedChat: chat === null ? null : hmac(String(chat.id)),
    pendingCode: code === null ? null : hmac(code),
  },
});

/** The module and the wake plan, over a fresh fake of the runtime cache. */
async function load({ secret = true, appAddress = true } = {}) {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_telegram_linking');
  vi.stubEnv('APP_BASE_URL', appAddress ? APP_BASE_URL : '');
  vi.stubEnv('TELEGRAM_WEBHOOK_SECRET', secret ? SECRET_KEY.toString('base64url') : '');
  const runtimeCache = await import('@/lib/runtime-cache');
  return {
    notifications: await import('.'),
    wakePlan: await import('@/lib/wake-plan'),
    cache: runtimeCache.processFakeRuntimeCache(),
  };
}

describe('the Telegram link', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let fake: FakeTelegram;
  let bot: BotCall;
  let loaded: Awaited<ReturnType<typeof load>>;
  let logged: string[];
  let restoreClock: () => void;

  const setClock = (at: number) => {
    restoreClock();
    restoreClock = installFakeClock(fixedClock(toEpochMs(at)));
  };
  const link = async () => db.select().from(telegramLinks);
  const codes = async () => db.select().from(telegramLinkCodes).orderBy(asc(telegramLinkCodes.id));
  const messageRows = async () =>
    db.select().from(notificationMessages).orderBy(asc(notificationMessages.id));
  const notices = async () => {
    const rows = await messageRows();
    return rows.filter((row) => row.kind === 'chat_unlinked_notice');
  };
  const journal = async (keys: readonly string[]) => {
    const entries = await db
      .select({
        key: journalEntries.messageKey,
        params: journalEntries.messageParams,
        objectId: journalEntries.lot2ObjectId,
      })
      .from(journalEntries)
      .orderBy(asc(journalEntries.id));
    return entries.filter((entry) => keys.includes(entry.key));
  };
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
    logged = [];
    for (const level of ['debug', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, level).mockImplementation((...line: unknown[]) => {
        logged.push(JSON.stringify(line));
      });
    }
    loaded = await load();
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    fake = createFakeTelegram();
    const ctx = { deadline: toEpochMs(NOW + CALL_BUDGET_MS), signal: new AbortController().signal };
    bot = { bot: fake, ctx };
  }, DATABASE_TEST_TIMEOUT_MS);

  describe('startLinking', () => {
    it('[TEL-29] [TEL-31] returns a code of 43 base64url characters once, with its deep link and its fallback, stores only its SHA-256 and writes its HMAC into the inbound filter', async () => {
      const started = await start();

      expect(started.code).toMatch(/^[\w-]{43}$/u);
      expect(started).toStrictEqual({
        code: started.code,
        deepLink: `https://t.me/egoscope_fake_bot?start=${started.code}`,
        botUsername: 'egoscope_fake_bot',
        expiresAt: NOW + VALIDITY_MS,
      });
      expect(await codes()).toMatchObject([
        {
          codeSha256: sha256(started.code),
          createdAt: new Date(NOW),
          expiresAt: new Date(NOW + VALIDITY_MS),
          usedAt: null,
        },
      ]);
      expect(await link()).toMatchObject([
        {
          status: 'awaiting_confirmation',
          statusChangedAt: new Date(NOW),
          chatId: null,
          rowVersion: 1,
        },
      ]);
      expect(await filter()).toStrictEqual(filterOf(null, started.code));
    });

    it('[TEL-29] keeps a code valid notifications.linkCodeValidityMinutes', async () => {
      await db.insert(parameterOverrides).values({
        parameterKey: 'notifications.linkCodeValidityMinutes',
        value: 30,
      });

      const { expiresAt } = await start();

      expect(expiresAt).toBe(NOW + 30 * MINUTE_MS);
    });

    it('[TEL-29] draws a new code and expires the earlier unused ones at it, leaving used and expired ones as they are', async () => {
      const used = await insertLinkCode(db, { code: 'used', overrides: { usedAt: new Date(NOW) } });
      const expired = await insertLinkCode(db, {
        code: 'expired',
        overrides: { expiresAt: new Date(NOW) },
      });
      const first = await start();
      setClock(NOW + MINUTE_MS);

      const second = await start();

      expect(second.code).not.toBe(first.code);
      const rows = await codes();
      expect(rows.map((row) => [row.codeSha256, row.expiresAt])).toStrictEqual([
        [used.codeSha256, used.expiresAt],
        [expired.codeSha256, expired.expiresAt],
        [sha256(first.code), new Date(NOW + MINUTE_MS)],
        [sha256(second.code), new Date(NOW + MINUTE_MS + VALIDITY_MS)],
      ]);
      expect(await link()).toMatchObject([
        {
          status: 'awaiting_confirmation',
          statusChangedAt: new Date(NOW + MINUTE_MS),
          rowVersion: 2,
        },
      ]);
    });

    it('[TEL-29] [TEL-37] awaits a new chat when the owner relinks a broken link', async () => {
      await insertTelegramLink(db, { overrides: { status: 'broken', chatId: OWNER.id } });

      await start();

      expect(await link()).toMatchObject([
        { status: 'awaiting_confirmation', chatId: null, linkedAt: null, rowVersion: 2 },
      ]);
    });

    it('[TEL-29] gives no code while the bot does not answer, and changes nothing', async () => {
      fake.failNext('getMe', [{ kind: 'unreachable' }]);

      expect(await loaded.notifications.startLinking(db, bot)).toStrictEqual({
        ok: false,
        error: { kind: 'failed', error: { kind: 'unreachable' } },
      });
      expect([await codes(), await link()]).toStrictEqual([[], []]);
    });

    it('[TEL-29] gives the code while the runtime cache fails, which the next pass repairs', async () => {
      await insertTelegramLink(db, { overrides: { ...ABSENT, inboundMode: 'polling' } });
      loaded.cache.setAvailable(false);

      const { code } = await start();

      expect(code).toMatch(/^[\w-]{43}$/u);
      const warnings = /inbound filter could not be written[\s\S]*wake plan could not be dropped/u;
      expect(logged.join('\n')).toMatch(warnings);
    });

    it('[TEL-31] writes no inbound filter without a webhook secret', async () => {
      loaded = await load({ secret: false });

      await start();

      expect(await filter()).toStrictEqual({ ok: true, filter: null });
    });

    it.each([
      ['polling', false],
      ['webhook', true],
    ] as const)('[TEL-29] in %s mode, keeps the wake plan: %s', async (inboundMode, isKept) => {
      await insertTelegramLink(db, { overrides: { ...ABSENT, inboundMode } });
      await loaded.wakePlan.writePlan(PLAN);

      await start();

      const { ok: isReadable } = await loaded.wakePlan.readPlan(NOW);
      expect(isReadable).toBe(isKept);
    });
  });

  describe('confirmChatLink', () => {
    it('[TEL-29] links the private chat, uses the code, closes the broken-link incident and sends the confirmation at once', async () => {
      await db.transaction(async (tx) => open(tx, { kind: 'telegram_link_broken' }));
      fake.deliver(OWNER, '/start');
      const { code } = await start();
      setClock(NOW + MINUTE_MS);

      expect(await confirm(OWNER, code)).toStrictEqual(ALONE);

      const at = new Date(NOW + MINUTE_MS);
      const [received] = fake.inbox(OWNER.id);
      const [codeRow] = await codes();
      expect(linesOf(received?.text)).toStrictEqual(CONFIRMATION);
      const linked = { status: 'linked', chatId: OWNER.id, linkedAt: at, lastSuccessfulSendAt: at };
      const sent = { status: 'sent', sentAt: at, text: received?.text, chatId: OWNER.id };
      const confirmation = { kind: 'link_confirmation', telegramMessageId: received?.messageId };
      expect({ link: await link(), messages: await messageRows() }).toMatchObject({
        link: [{ ...linked, statusChangedAt: at }],
        messages: [{ ...confirmation, ...sent, createdAt: at }],
      });
      expect({
        usedAt: codeRow?.usedAt,
        dailyCounts: await db.select().from(notificationDailyCounts),
        incidents: await db.select({ status: incidents.status }).from(incidents),
        journal: await journal(['telegram_linked']),
      }).toStrictEqual({
        usedAt: at,
        dailyCounts: [],
        incidents: [{ status: 'closed' }],
        journal: [{ key: 'telegram_linked', params: {}, objectId: null }],
      });
      expect(await filter()).toStrictEqual(filterOf(OWNER, null));
    });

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

    it('[TEL-29] leaves the confirmation for the delivery while the app has no address to link to', async () => {
      loaded = await load({ appAddress: false });

      await linkChat(OWNER);

      expect(fake.inbox(OWNER.id)).toStrictEqual([]);
      expect(await messageRows()).toMatchObject([{ kind: 'link_confirmation', status: 'to_send' }]);
    });

    it.each([
      ['group', 'group'],
      ['supergroup', 'group'],
      ['channel', 'channel'],
    ] as const)(
      '[TEL-29] [TEL-31] refuses a valid code sent from a %s, journaled as from a %s, with no reply',
      async (type, conversation) => {
        const chat: Chat = { id: -100_700_000_303, type };
        fake.deliver(chat, '/start');
        const { code } = await start();

        expect(await confirm(chat, code)).toStrictEqual(refusal('not_private_chat'));
        expect(await codes()).toMatchObject([{ usedAt: null }]);
        expect(await link()).toMatchObject([{ status: 'awaiting_confirmation', chatId: null }]);
        expect(fake.inbox(chat.id)).toStrictEqual([]);
        expect(await journal(['telegram_link_code_refused'])).toStrictEqual([
          { key: 'telegram_link_code_refused', params: { conversation }, objectId: null },
        ]);
      },
    );

    it('[TEL-31] refuses an unknown code with no reply', async () => {
      fake.deliver(OWNER, '/start');
      await start();

      expect(await confirm(OWNER, 'unknown-code')).toStrictEqual(refusal('unknown_code'));
      expect(fake.inbox(OWNER.id)).toStrictEqual([]);
      expect(await journal(['telegram_link_code_refused'])).toStrictEqual([
        { key: 'telegram_link_code_refused', params: { conversation: 'private' }, objectId: null },
      ]);
    });

    it('[TEL-31] refuses a code already used, even by the chat it linked', async () => {
      await linkChat(OWNER);
      const { code } = await start();
      await confirm(NEW_PHONE, code);

      expect(await confirm(OWNER, code)).toStrictEqual(refusal('used_code'));
      expect(await link()).toMatchObject([{ status: 'linked', chatId: NEW_PHONE.id }]);
    });

    it('[TEL-29] [TEL-31] links until the code expires, and refuses it from its expiry on', async () => {
      fake.deliver(OWNER, '/start');
      const { code } = await start();
      setClock(NOW + VALIDITY_MS);
      const refused = await confirm(OWNER, code);
      setClock(NOW + VALIDITY_MS - 1);

      const linked = await confirm(OWNER, code);

      expect(refused).toStrictEqual(refusal('expired_code'));
      expect(linked).toStrictEqual(ALONE);
    });

    it('[TEL-29] [CL-TEL-23] never stores, journals or logs the code, refused attempts included', async () => {
      fake.deliver(OWNER, '/start');
      const { code } = await start();
      await confirm({ ...OWNER, type: 'group' }, code);
      fake.failNext('sendMessage', [{ kind: 'unreachable' }]);
      await confirm(OWNER, code);
      await confirm(OWNER, code);

      const stored = JSON.stringify([await codes(), await journal(['telegram_link_code_refused'])]);
      expect(await journal(['telegram_link_code_refused'])).toHaveLength(2);
      expect(logged).not.toStrictEqual([]);
      expect(stored).not.toContain(code);
      expect(logged.join('\n')).not.toContain(code);
    });
  });

  describe('replacing the chat', () => {
    it('[TEL-30] keeps the old chat linked, and in the inbound filter, until the new one confirms', async () => {
      await linkChat(OWNER);

      const { code } = await start();

      expect(await link()).toMatchObject([{ status: 'linked', chatId: OWNER.id }]);
      expect(await loaded.notifications.linkStatus(db)).toMatchObject({
        status: 'linked',
        codeExpiresAt: NOW + VALIDITY_MS,
      });
      expect(await filter()).toStrictEqual(filterOf(OWNER, code));
    });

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
      expect(await filter()).toStrictEqual(filterOf(NEW_PHONE, null));
    });

    it('[TEL-30] sends no notice when the linked chat confirms again', async () => {
      await linkChat(OWNER);

      expect(await linkChat(OWNER)).toStrictEqual(ALONE);
      expect(fake.inbox(OWNER.id).map((message) => linesOf(message.text)[0])).toStrictEqual([
        CONFIRMATION[0],
        CONFIRMATION[0],
      ]);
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

    it('[TEL-30] discards the notice that the quota of Telegram holds back', async () => {
      await db
        .insert(parameterOverrides)
        .values({ parameterKey: 'quotas.telegram.messagesPerSecond', value: 1 });
      await linkChat(OWNER);
      setClock(NOW + MINUTE_MS);

      await linkChat(NEW_PHONE);

      expect(fake.inbox(OWNER.id)).toHaveLength(1);
      expect(await notices()).toMatchObject([{ status: 'discarded', discardReason: 'unlinked' }]);
    });
  });

  describe('unlink', () => {
    it('[TEL-30] [CL-TEL-20] stops all sending: discards every unsent message, expires the codes and sends nothing', async () => {
      await linkChat(OWNER);
      const updates = { lastUpdateId: 42, lastUpdateAt: new Date(NOW) };
      await db.update(telegramLinks).set(updates).where(eq(telegramLinks.id, 1));
      const alert = await insertNotificationMessage(db, { overrides: { kind: 'alert' } });
      const deferred = await insertNotificationMessage(db, {
        overrides: { kind: 'incident_start', status: 'deferred' },
      });
      const test = await insertNotificationMessage(db);
      const failed = await insertNotificationMessage(db, {
        overrides: { kind: 'alert_update', ...FAILED },
      });
      await start();
      setClock(NOW + MINUTE_MS);

      expect(await loaded.notifications.unlink(db)).toStrictEqual({ ok: true, value: undefined });

      const unsent = new Set([alert.id, deferred.id, test.id, failed.id]);
      const codeRows = await codes();
      const lastCode = codeRows.at(-1);
      expect({ link: await link(), codeExpiry: lastCode?.expiresAt }).toMatchObject({
        link: [
          {
            ...ABSENT,
            statusChangedAt: lastCode?.expiresAt,
            lastSuccessfulSendAt: null,
            ...updates,
          },
        ],
        codeExpiry: new Date(NOW + MINUTE_MS),
      });
      const rows = await messageRows();
      expect(
        rows.map((row) => [row.kind, unsent.has(row.id) ? row.discardReason : row.status]),
      ).toStrictEqual([
        ['link_confirmation', 'sent'],
        ['alert', 'unlinked'],
        ['incident_start', 'unlinked'],
        ['test_message', 'unlinked'],
        ['alert_update', 'unlinked'],
      ]);
      expect({
        inbox: fake.inbox(OWNER.id).length,
        journal: await journal(['telegram_unlinked', 'telegram_message_discarded']),
        filter: await filter(),
      }).toStrictEqual({
        inbox: 1,
        journal: [
          discardedEntry('alerts', alert.id),
          discardedEntry('incidents', deferred.id),
          { key: 'telegram_unlinked', params: {}, objectId: null },
        ],
        filter: filterOf(null, null),
      });
    });

    it('[TEL-30] unlinks a chat still awaited', async () => {
      await start();

      expect(await loaded.notifications.unlink(db)).toStrictEqual({ ok: true, value: undefined });
      expect(await link()).toMatchObject([{ status: 'not_linked' }]);
    });

    it.each([
      ['no link was ever made', async () => link()],
      ['the link is not linked', async () => insertTelegramLink(db, { overrides: ABSENT })],
    ])('[TEL-30] refuses to unlink while %s, changing nothing', async (_, arrange) => {
      await arrange();
      await insertNotificationMessage(db);

      expect(await loaded.notifications.unlink(db)).toStrictEqual(refusal('not_linked'));
      expect(await messageRows()).toMatchObject([{ status: 'to_send' }]);
      expect(await journal(['telegram_unlinked'])).toStrictEqual([]);
    });
  });
});
