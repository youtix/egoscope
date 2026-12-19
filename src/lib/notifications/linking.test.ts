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

import type { UpdateClaim } from './linking';
import type { BotCall } from './queries';
import type { Database, Transaction } from '@/lib/db';
import type { Chat, FakeTelegram } from '@/lib/telegram';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const NOW = toEpochMs(Date.UTC(2026, 10, 21, 9));
const MINUTE_MS = 60_000;
const VALIDITY_MS = 15 * MINUTE_MS;
// The deadline of the calls to the fake bot: a day, past every instant that a test moves to.
const CALL_BUDGET_MS = 86_400_000;
const SECRET_KEY = randomBytes(32);
const APP_BASE_URL = 'https://egoscope.example.test';
// The delay that Telegram asks for after getMe: half a minute.
const GET_ME_RETRY_AFTER_MS = 30_000;
const OWNER: Chat = { id: 700_000_101, type: 'private' };
const NEW_PHONE: Chat = { id: 700_000_202, type: 'private' };
const CONFIRMATION = [
  '<b>Egoscope · Telegram linked</b>',
  'Egoscope is linked to this chat.',
  'You will receive here the notifications turned on in settings. Nothing is done from Telegram: each message links to the app.',
  `<a href="${APP_BASE_URL}/settings/notifications">Open the notification settings</a>`,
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
// Every kind of message that has a category, with it (notifications domain model §4).
const CATEGORIZED = [
  ['backtest_request_to_do', 'backtest_requests'],
  ['deadline_changed', 'backtest_requests'],
  ['deadline_reminder', 'backtest_requests'],
  ['alert', 'alerts'],
  ['alert_update', 'alerts'],
  ['tracked_game_result', 'tracked_results'],
  ['new_type_proposal', 'type_proposals'],
  ['incident_start', 'incidents'],
  ['incident_reminder', 'incidents'],
  ['incident_end', 'incidents'],
  ['export_reminder', 'incidents'],
] as const;
const discardedEntry = (category: string, objectId: number) => ({
  key: 'telegram_message_discarded',
  params: { category },
  objectId,
});
type Entry = Readonly<{ objectId: number | null }>;
const byObject = (left: Entry, right: Entry) => (left.objectId ?? 0) - (right.objectId ?? 0);
/** The inbound filter of the linked chat `chat` and the pending `code`. */
const filterOf = (chat: Chat | null, code: string | null) => ({
  ok: true,
  filter: {
    linkedChat: chat === null ? null : hmac(String(chat.id)),
    pendingCode: code === null ? null : hmac(code),
  },
});

/** A claim of the update 9, which it records on the link row. */
async function claimNinth(tx: Transaction) {
  await tx.update(telegramLinks).set({ lastUpdateId: 9 }).where(eq(telegramLinks.id, 1));
  return 'claimed' as const;
}

/** The module and the wake plan, over a fresh fake of the runtime cache. */
async function load({ secret = true } = {}) {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_telegram_linking');
  vi.stubEnv('APP_BASE_URL', APP_BASE_URL);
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
  /** Links the owner's chat, which first writes to the bot, through a code of its own. */
  const linkOwner = async () => {
    fake.deliver(OWNER, '/start');
    const { code } = await start();
    return confirm(OWNER, code);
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

    it('[TEL-29] keeps the wake plan at the first link, which listens through the webhook', async () => {
      await loaded.wakePlan.writePlan(PLAN);

      await start();

      expect(await loaded.wakePlan.readPlan(NOW)).toMatchObject({ ok: true });
      expect(await link()).toMatchObject([{ inboundMode: 'webhook' }]);
    });

    it('[TEL-29] [TRV-04] asks getMe within the quota of Telegram, and gives no code while it is held back, with the instant it frees, changing nothing', async () => {
      fake.failNext('getMe', [{ kind: 'rate_limited', retryAfterMs: GET_ME_RETRY_AFTER_MS }]);
      const refused = await loaded.notifications.startLinking(db, bot);

      const deferred = await loaded.notifications.startLinking(db, bot);

      expect([refused, deferred]).toStrictEqual([
        {
          ok: false,
          error: {
            kind: 'failed',
            error: { kind: 'rate_limited', retryAfterMs: GET_ME_RETRY_AFTER_MS },
          },
        },
        { ok: false, error: { kind: 'deferred', availableAt: NOW + GET_ME_RETRY_AFTER_MS } },
      ]);
      expect([await codes(), await link()]).toStrictEqual([[], []]);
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

    it.each([
      ['group', 'group'],
      ['supergroup', 'group'],
      ['channel', 'channel'],
    ] as const)(
      '[TEL-29] [TEL-31] [CA-TEL-20] refuses a valid code sent from a %s, journaled as from a %s, with no reply',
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
      await linkOwner();
      const { code } = await start();
      await confirm(NEW_PHONE, code);

      expect(await confirm(OWNER, code)).toStrictEqual(refusal('used_code'));
      expect(await link()).toMatchObject([{ status: 'linked', chatId: NEW_PHONE.id }]);
    });

    it('[TEL-29] [TEL-31] [CA-TEL-12] links until the code expires, and refuses it from its expiry on', async () => {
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

    it('[TEL-31] runs nothing after a claim that finds its update already handled, and says so', async () => {
      fake.deliver(OWNER, '/start');
      const { code } = await start();
      const claimUpdate = vi.fn<UpdateClaim>().mockResolvedValue('already_handled');
      const request = { chat: OWNER, code, claim: claimUpdate };

      const answer = await loaded.notifications.confirmChatLink(db, bot, request);
      expect(answer).toStrictEqual(refusal('already_handled'));
      expect(claimUpdate).toHaveBeenCalledWith(expect.anything(), NOW);
      expect(await codes()).toMatchObject([{ usedAt: null }]);
      expect(await link()).toMatchObject([{ status: 'awaiting_confirmation', chatId: null }]);
      expect([fake.inbox(OWNER.id), await journal(['telegram_linked'])]).toStrictEqual([[], []]);
    });

    it('[TEL-31] commits the claim, run first, with the refusal of a code', async () => {
      const chat: Chat = { id: -100_700_000_303, type: 'group' };
      await start();

      const request = { chat, code: '', claim: claimNinth };
      const answer = await loaded.notifications.confirmChatLink(db, bot, request);
      expect(answer).toStrictEqual(refusal('not_private_chat'));
      expect(await link()).toMatchObject([{ lastUpdateId: 9 }]);
      expect(await journal(['telegram_link_code_refused'])).toHaveLength(1);
    });
  });

  describe('replacing the chat', () => {
    it('[TEL-30] keeps the old chat linked, and in the inbound filter, until the new one confirms', async () => {
      await linkOwner();

      const { code } = await start();

      expect(await link()).toMatchObject([{ status: 'linked', chatId: OWNER.id }]);
      expect(await loaded.notifications.linkStatus(db)).toMatchObject({
        status: 'linked',
        codeExpiresAt: NOW + VALIDITY_MS,
      });
      expect(await filter()).toStrictEqual(filterOf(OWNER, code));
    });
  });

  describe('unlink', () => {
    it('[TEL-30] [CL-TEL-20] stops all sending: discards every unsent message, expires the codes and sends nothing', async () => {
      await linkOwner();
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

    it('[TEL-30] [CL-TEL-20] journals each discarded message under the category of its kind', async () => {
      await linkOwner();
      const inserted = await Promise.all(
        CATEGORIZED.map(async ([kind]) => insertNotificationMessage(db, { overrides: { kind } })),
      );

      await loaded.notifications.unlink(db);

      const expected = CATEGORIZED.map(([, category], index) =>
        discardedEntry(category, inserted[index]?.id ?? 0),
      );
      const entries = await journal(['telegram_message_discarded']);
      expect(entries.toSorted(byObject)).toStrictEqual(expected.toSorted(byObject));
    });

    it('[TEL-30] [TEL-37] closes the broken-link incident when the owner unlinks a broken link', async () => {
      await insertTelegramLink(db, { overrides: { status: 'broken', chatId: OWNER.id } });
      await db.transaction(async (tx) => open(tx, { kind: 'telegram_link_broken' }));

      expect(await loaded.notifications.unlink(db)).toStrictEqual({ ok: true, value: undefined });
      expect(await db.select({ status: incidents.status }).from(incidents)).toStrictEqual([
        { status: 'closed' },
      ]);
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
