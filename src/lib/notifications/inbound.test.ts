import { createHmac } from 'node:crypto';

import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  incidents,
  journalEntries,
  notificationMessages,
  telegramLinks,
} from '@/lib/db';
import { createFakeTelegram } from '@/lib/telegram';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertNotificationMessage,
  insertTelegramLink,
  noQueryDatabase,
} from '@/lib/testing';
import { fixedClock, installFakeClock, now, toEpochMs } from '@/lib/time';

import type { BotCall } from './queries';
import type { Database } from '@/lib/db';
import type { Chat, FakeTelegram, InboundUpdate } from '@/lib/telegram';
import type { EpochMs } from '@/lib/time';

const { getDb, logger, failure } = vi.hoisted(() => ({
  getDb: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  // The journal entry whose next write fails once, a failure of a handling after its claim.
  failure: { messageKey: '', error: 'The journal entry could not be written.' },
}));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));
vi.mock(import('@/lib/log'), () => ({ logger }));
vi.mock(import('@/lib/journal'), async (importOriginal) => {
  const journal = await importOriginal();
  const record: typeof journal.record = async (tx, entry) => {
    if (entry.messageKey === failure.messageKey) {
      failure.messageKey = '';
      throw new Error(failure.error);
    }
    return await journal.record(tx, entry);
  };
  return { ...journal, record };
});

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const INSTANCE_COUNTERS = Symbol.for('egoscope.wake-plan.instance-counters');
// Monday 21 December 2026, 09:00 UTC.
const NOW = toEpochMs(Date.UTC(2026, 11, 21, 9));
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
// The time left to the bot's calls of a webhook delivery: four minutes from its arrival.
const WEBHOOK_CALL_BUDGET_MS = 240_000;
// The deadline of the calls to the fake bot on the database path: a day.
const CALL_BUDGET_MS = DAY_MS;
const KEY_BYTES = 32;
const SECRET_KEY = Buffer.alloc(KEY_BYTES, 5);
const APP_BASE_URL = 'https://egoscope.example.test';
const OWNER: Chat = { id: 700_000_101, type: 'private' };
const STRANGER: Chat = { id: 700_000_909, type: 'private' };
const GROUP: Chat = { id: -100_700_000_303, type: 'group' };
const SUPERGROUP: Chat = { id: -100_700_000_404, type: 'supergroup' };
const CHANNEL: Chat = { id: -100_700_000_505, type: 'channel' };
// A code of the right form that the bot never issued.
const WRONG_CODE = 'w'.repeat(43);
const NOT_OPENED = 'A Telegram update needs the database, which could not be opened.';

const hmac = (value: string) => createHmac('sha256', SECRET_KEY).update(value).digest('hex');
const at = (minutes: number) => toEpochMs(NOW + minutes * MINUTE_MS);
const byText = (left: string, right: string) => Number(left > right) - Number(left < right);

/** The module, the wake plan and the scheduler, as a fresh server instance loads them. */
async function load({ secret = true } = {}) {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_telegram_inbound');
  vi.stubEnv('APP_BASE_URL', APP_BASE_URL);
  vi.stubEnv('TELEGRAM_WEBHOOK_SECRET', secret ? SECRET_KEY.toString('base64url') : '');
  vi.stubGlobal(PROCESS_FAKE, undefined);
  vi.stubGlobal(INSTANCE_COUNTERS, undefined);
  const runtimeCache = await import('@/lib/runtime-cache');
  return {
    notifications: await import('.'),
    wakePlan: await import('@/lib/wake-plan'),
    scheduler: await import('@/lib/scheduler'),
    cache: runtimeCache.processFakeRuntimeCache(),
  };
}

describe('the Telegram updates', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let fake: FakeTelegram;
  let bot: BotCall;
  let loaded: Awaited<ReturnType<typeof load>>;
  let restoreClock: () => void;

  const setClock = (instant: number) => {
    restoreClock();
    restoreClock = installFakeClock(fixedClock(toEpochMs(instant)));
  };
  const updateOf = (body: unknown): InboundUpdate => {
    const parsed = fake.parseUpdate(body);
    if (!parsed.ok) {
      throw new Error('The test expected an update.');
    }
    return parsed.update;
  };
  /** The webhook receives `body` at `arrival`, the clock's instant unless told otherwise. */
  const receive = async (body: unknown, arrival: EpochMs = now()) => {
    const update = updateOf(body);
    await loaded.notifications.handleInbound(fake, update, arrival);
    return update;
  };
  const processBody = async (body: unknown) =>
    loaded.notifications.processUpdate(db, bot, updateOf(body));
  const link = async () => db.select().from(telegramLinks);
  const journal = async (key: string) =>
    db
      .select({ occurredAt: journalEntries.occurredAt, params: journalEntries.messageParams })
      .from(journalEntries)
      .where(eq(journalEntries.messageKey, key))
      .orderBy(asc(journalEntries.id));
  const counted = async () => {
    const drained = await loaded.wakePlan.drainCounters();
    return drained.ok ? drained.counters.attempts : drained;
  };
  /** A code that the bot issued for `chat`, which wrote to the bot first. */
  const issueCode = async (chat: Chat = OWNER) => {
    fake.deliver(chat, '/start');
    const started = await loaded.notifications.startLinking(db, bot);
    if (!started.ok) {
      throw new Error('The test expected a code.');
    }
    return started.value.code;
  };
  /** Links the owner's chat through the database path. */
  const linkOwner = async () => {
    const code = await issueCode();
    return processBody(fake.deliver(OWNER, `/start ${code}`));
  };

  beforeEach(async () => {
    restoreClock = installFakeClock(fixedClock(NOW));
    onTestFinished(() => {
      restoreClock();
    });
    vi.clearAllMocks();
    failure.messageKey = '';
    loaded = await load();
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    getDb.mockResolvedValue({ ok: true, db });
    fake = createFakeTelegram();
    const ctx = { deadline: toEpochMs(NOW + CALL_BUDGET_MS), signal: new AbortController().signal };
    bot = { bot: fake, ctx };
  }, DATABASE_TEST_TIMEOUT_MS);

  describe('handleInbound, the webhook', () => {
    it('[TEL-29] [TEL-31] opens the database for a /start from a private chat with the pending code, which links it and sends it the confirmation alone', async () => {
      const code = await issueCode();

      const update = await receive(fake.deliver(OWNER, `/start ${code}`));

      expect(getDb).toHaveBeenCalledOnce();
      expect(await link()).toMatchObject([
        {
          status: 'linked',
          chatId: OWNER.id,
          lastUpdateId: update.updateId,
          lastUpdateAt: new Date(NOW),
        },
      ]);
      expect(fake.inbox(OWNER.id)).toHaveLength(1);
      expect(await counted()).toStrictEqual([]);
    });

    it('[TEL-31] opens the database for an update of the linked chat, which it claims and journals nothing of', async () => {
      await receive(fake.deliver(OWNER, `/start ${await issueCode()}`));
      setClock(at(1));

      const update = await receive(fake.deliver(OWNER, 'Hello'));

      expect(getDb).toHaveBeenCalledTimes(2);
      expect(await link()).toMatchObject([
        { status: 'linked', lastUpdateId: update.updateId, lastUpdateAt: new Date(at(1)) },
      ]);
      expect(await journal('telegram_update_ignored')).toStrictEqual([]);
      expect(fake.inbox(OWNER.id)).toHaveLength(1);
      expect(await counted()).toStrictEqual([]);
    });

    it('[TEL-31] [CL-TRV-21] [CA-TEL-20] counts every other update with its instant and its kind of chat, without the database, and the next pass journals each one, never its text or a code', async () => {
      await receive(fake.deliver(OWNER, `/start ${await issueCode()}`));
      const code = await issueCode();
      const stub = noQueryDatabase();
      getDb.mockClear();
      getDb.mockResolvedValue({ ok: true, db: stub.db });
      const sent: readonly (readonly [Chat, string])[] = [
        [STRANGER, 'Hello'],
        [STRANGER, `/start ${WRONG_CODE}`],
        [GROUP, `/start ${code}`],
        [SUPERGROUP, `/start@egoscope_fake_bot ${code}`],
        [CHANNEL, 'News'],
      ];

      // Each update is handled a minute after its arrival, and counted at its arrival.
      for (const [index, [chat, text]] of sent.entries()) {
        setClock(at(2 * index + 1));
        await receive(fake.deliver(chat, text), at(2 * index));
      }
      setClock(at(2 * sent.length + 1));
      await receive(fake.block(STRANGER), at(2 * sent.length));

      expect({ db: getDb.mock.calls.length, queries: stub.attempts() }).toStrictEqual({
        db: 0,
        queries: [],
      });
      expect([GROUP, SUPERGROUP, CHANNEL, STRANGER].map(({ id }) => fake.inbox(id))).toStrictEqual([
        [],
        [],
        [],
        [],
      ]);
      await loaded.scheduler.execute(db, []);
      const conversations = ['private', 'private', 'group', 'group', 'channel', 'private'];
      expect(await journal('telegram_update_ignored')).toStrictEqual(
        conversations.map((conversation, index) => ({
          occurredAt: new Date(at(2 * index)),
          params: { conversation },
        })),
      );
      const everything = JSON.stringify(await db.select().from(journalEntries));
      expect(
        [code, WRONG_CODE, 'Hello', 'News'].filter((text) => everything.includes(text)),
      ).toStrictEqual([]);
    });

    it('[TEL-31] counts the linked chat itself as a stranger while the filter is missing', async () => {
      await insertTelegramLink(db, { overrides: { chatId: OWNER.id } });
      getDb.mockClear();

      await receive(fake.deliver(OWNER, 'Hello'));

      expect(getDb).not.toHaveBeenCalled();
      expect(await counted()).toStrictEqual([{ kind: 'private', at: NOW }]);
    });

    it("[TEL-31] opens nothing for the owner's /start with the pending code while the filter is missing", async () => {
      const code = await issueCode();
      await loaded.cache.delete('telegram:inbound');
      const stub = noQueryDatabase();
      getDb.mockResolvedValue({ ok: true, db: stub.db });

      await receive(fake.deliver(OWNER, `/start ${code}`));

      expect({ db: getDb.mock.calls.length, queries: stub.attempts() }).toStrictEqual({
        db: 0,
        queries: [],
      });
      expect(fake.inbox(OWNER.id)).toStrictEqual([]);
      expect(await counted()).toStrictEqual([{ kind: 'private', at: NOW }]);
    });

    it('[TEL-31] opens nothing while the cache cannot be read, not even for the pending code', async () => {
      const linking = await receive(fake.deliver(OWNER, `/start ${await issueCode()}`));
      const code = await issueCode();
      getDb.mockClear();
      loaded.cache.setAvailable(false);

      await receive(fake.deliver(OWNER, 'Hello'));
      await receive(fake.deliver(OWNER, `/start ${code}`));

      expect(getDb).not.toHaveBeenCalled();
      expect(await link()).toMatchObject([{ lastUpdateId: linking.updateId }]);
    });

    it('[TEL-31] counts the linked chat as a stranger without the webhook secret, whatever the filter holds', async () => {
      loaded = await load({ secret: false });
      await loaded.wakePlan.writeInboundFilter({
        linkedChat: hmac(String(OWNER.id)),
        pendingCode: hmac(WRONG_CODE),
      });

      await receive(fake.deliver(OWNER, 'Hello'));
      setClock(at(1));
      await receive(fake.deliver(OWNER, `/start ${WRONG_CODE}`));

      expect(getDb).not.toHaveBeenCalled();
      expect(await counted()).toStrictEqual([
        { kind: 'private', at: NOW },
        { kind: 'private', at: at(1) },
      ]);
    });

    it('[TEL-31] opens nothing and counts nothing for an update without a readable chat', async () => {
      await receive(fake.deliver(OWNER, `/start ${await issueCode()}`));
      getDb.mockClear();

      await loaded.notifications.handleInbound(
        fake,
        { kind: 'other', updateId: 9, chat: null },
        NOW,
      );

      expect(getDb).not.toHaveBeenCalled();
      expect(await counted()).toStrictEqual([]);
    });

    it('[TEL-31] logs a database that cannot be opened, and does nothing else', async () => {
      const code = await issueCode();
      const error = { kind: 'database-not-configured' };
      getDb.mockResolvedValue({ ok: false, error });

      await receive(fake.deliver(OWNER, `/start ${code}`));

      expect(logger.error).toHaveBeenCalledWith(NOT_OPENED, { error });
      expect(await link()).toMatchObject([{ status: 'awaiting_confirmation', lastUpdateId: null }]);
      expect(fake.inbox(OWNER.id)).toStrictEqual([]);
      expect(await counted()).toStrictEqual([]);
    });

    it.each([
      ['a moment less than four minutes', 1, WEBHOOK_CALL_BUDGET_MS - 1],
      ['four minutes', 0, WEBHOOK_CALL_BUDGET_MS],
      ['four minutes and a moment', 0, WEBHOOK_CALL_BUDGET_MS + 1],
    ])(
      '[TEL-29] calls the bot until four minutes after the update arrived: an update received %s ago gets %i confirmation',
      async (_, confirmations, age) => {
        const code = await issueCode();
        const send = vi.spyOn(fake, 'sendMessage');

        await receive(fake.deliver(OWNER, `/start ${code}`), toEpochMs(NOW - age));

        expect(await link()).toMatchObject([{ status: 'linked', chatId: OWNER.id }]);
        expect(fake.inbox(OWNER.id)).toHaveLength(confirmations);
        await new Promise((resolve) => setTimeout(resolve)); // past any timer set for the deadline
        expect(send.mock.calls[0]?.[0].deadline).toBe(NOW - age + WEBHOOK_CALL_BUDGET_MS);
        expect(send.mock.calls[0]?.[0].signal.aborted).toBe(false);
      },
    );
  });

  describe('processUpdate, the database path', () => {
    it('[TEL-31] handles an update once, even delivered twice at the same time, the link row written at the first one', async () => {
      const body = fake.deliver(STRANGER, 'Hello');

      const outcomes = await Promise.all([processBody(body), processBody(body)]);
      setClock(at(1));
      outcomes.push(await processBody(body));

      expect(outcomes.toSorted(byText)).toStrictEqual([
        'already_handled',
        'already_handled',
        'stranger',
      ]);
      expect(await link()).toMatchObject([
        {
          status: 'not_linked',
          statusChangedAt: new Date(NOW),
          chatId: null,
          lastUpdateId: updateOf(body).updateId,
          lastUpdateAt: new Date(NOW),
        },
      ]);
      expect(await journal('telegram_update_ignored')).toStrictEqual([
        { occurredAt: new Date(NOW), params: { conversation: 'private' } },
      ]);
    });

    it('[TEL-29] [TEL-31] links once on a /start delivered twice at the same time and once more, and journals no refusal of its used code', async () => {
      const code = await issueCode();
      const body = fake.deliver(OWNER, `/start ${code}`);

      const outcomes = await Promise.all([processBody(body), processBody(body)]);
      outcomes.push(await processBody(body));

      expect(outcomes.toSorted(byText)).toStrictEqual([
        'already_handled',
        'already_handled',
        'linked',
      ]);
      expect(fake.inbox(OWNER.id)).toHaveLength(1);
      expect({
        linked: await journal('telegram_linked'),
        refused: await journal('telegram_link_code_refused'),
      }).toMatchObject({ linked: [{}], refused: [] });
    });

    it.each([
      { case: "a stranger's update", isStart: false, messageKey: 'telegram_update_ignored' },
      {
        case: "the owner's /start with the pending code",
        isStart: true,
        messageKey: 'telegram_linked',
      },
    ] as const)(
      '[TEL-31] leaves $case unclaimed when its handling fails after the claim, and handles it delivered again',
      async ({ isStart, messageKey }) => {
        const code = await issueCode();
        const before = await link();
        const chat = isStart ? OWNER : STRANGER;
        const body = fake.deliver(chat, isStart ? `/start ${code}` : 'Hello');
        failure.messageKey = messageKey;

        await expect(processBody(body)).rejects.toThrow(failure.error);
        expect(await link()).toStrictEqual(before);
        expect(await processBody(body)).toBe(isStart ? 'linked' : 'stranger');
        expect(await link()).toMatchObject([{ lastUpdateId: updateOf(body).updateId }]);
        const entries = await journal(messageKey);
        expect({ entries: entries.length, sent: fake.inbox(chat.id).length }).toStrictEqual({
          entries: 1,
          sent: Number(isStart),
        });
      },
    );

    // The instant of the last update handled: a minute ago, a moment less than a day ago, a day ago.
    const RECENT = new Date(NOW - MINUTE_MS);
    const WITHIN_A_DAY = new Date(NOW - DAY_MS + 1);
    const A_DAY_AGO = new Date(NOW - DAY_MS);

    it.each([
      { case: 'the first update', last: [null, null], updateId: 7, outcome: 'stranger' },
      { case: 'the next update', last: [100, RECENT], updateId: 101, outcome: 'stranger' },
      {
        case: 'the same update within 24 hours',
        last: [100, WITHIN_A_DAY],
        updateId: 100,
        outcome: 'already_handled',
      },
      {
        case: 'an earlier update within 24 hours',
        last: [100, WITHIN_A_DAY],
        updateId: 99,
        outcome: 'already_handled',
      },
      {
        case: 'the same id 24 hours on, a new sequence',
        last: [100, A_DAY_AGO],
        updateId: 100,
        outcome: 'stranger',
      },
      {
        case: 'a lower id 24 hours on, a new sequence',
        last: [100, A_DAY_AGO],
        updateId: 7,
        outcome: 'stranger',
      },
    ] as const)(
      '[TEL-31] reads $case as Telegram numbers it',
      async ({ last, updateId, outcome }) => {
        const [lastUpdateId, lastUpdateAt] = last;
        const unlinked = { status: 'not_linked', chatId: null, linkedAt: null } as const;
        await insertTelegramLink(db, { overrides: { ...unlinked, lastUpdateId, lastUpdateAt } });
        const update = { kind: 'other', updateId, chat: STRANGER } as const;
        const handled = { lastUpdateId: updateId, lastUpdateAt: new Date(NOW) };
        const stored = new Map<string, object>([
          ['already_handled', { lastUpdateId, lastUpdateAt }],
          ['stranger', handled],
        ]);

        expect(await loaded.notifications.processUpdate(db, bot, update)).toBe(outcome);
        expect(await link()).toMatchObject([stored.get(outcome)]);
        expect(await journal('telegram_update_ignored')).toHaveLength(
          Number(outcome === 'stranger'),
        );
      },
    );

    it.each([
      ['group', GROUP, 'group'],
      ['supergroup', SUPERGROUP, 'group'],
      ['channel', CHANNEL, 'channel'],
    ] as const)(
      '[TEL-01] [CA-TEL-20] refuses the pending code from a %s, sends that chat nothing and claims its update',
      async (_, chat, conversation) => {
        const code = await issueCode(chat);
        const body = fake.deliver(chat, `/start ${code}`);

        expect(await processBody(body)).toBe('refused');
        expect(fake.inbox(chat.id)).toStrictEqual([]);
        expect(await link()).toMatchObject([
          { status: 'awaiting_confirmation', chatId: null, lastUpdateId: updateOf(body).updateId },
        ]);
        expect(await journal('telegram_link_code_refused')).toMatchObject([
          { occurredAt: new Date(NOW), params: { conversation } },
        ]);
      },
    );

    it('[TEL-03] [TEL-01] [CL-TEL-06] processes no command but the link: what the linked chat sends changes nothing but the last update, strangers are journaled, and nobody gets a reply', async () => {
      await linkOwner();
      await insertNotificationMessage(db, { overrides: { kind: 'alert' } });
      const [before] = await link();
      const messagesBefore = await db.select().from(notificationMessages);
      const sent: readonly (readonly [Chat, string])[] = [
        [OWNER, '/stop'],
        [OWNER, '/unlink'],
        [OWNER, '/start'],
        [OWNER, 'Pause the notifications'],
        [STRANGER, '/unlink'],
        [SUPERGROUP, '/stop'],
      ];

      const outcomes: string[] = [];
      const bodies = sent.map(([chat, text]) => fake.deliver(chat, text));
      for (const body of bodies) {
        outcomes.push(await processBody(body));
      }

      expect(outcomes).toStrictEqual([
        ...Array.from({ length: 4 }, () => 'linked_chat'),
        'stranger',
        'stranger',
      ]);
      const [after] = await link();
      expect(after).toStrictEqual({ ...before, lastUpdateId: updateOf(bodies.at(-1)).updateId });
      expect(await db.select().from(notificationMessages)).toStrictEqual(messagesBefore);
      expect([OWNER, STRANGER, SUPERGROUP].map(({ id }) => fake.inbox(id).length)).toStrictEqual([
        1, 0, 0,
      ]);
      expect(await journal('telegram_update_ignored')).toMatchObject([
        { params: { conversation: 'private' } },
        { params: { conversation: 'group' } },
      ]);
    });

    it('[TEL-37] breaks the link when the linked chat blocks the bot, as a permanent failure does, and once only', async () => {
      await linkOwner();
      await insertNotificationMessage(db, { overrides: { kind: 'alert' } });
      setClock(at(5));

      const outcomes = [await processBody(fake.block(OWNER)), await processBody(fake.block(OWNER))];

      expect(outcomes).toStrictEqual(['link_broken', 'linked_chat']);
      expect(await link()).toMatchObject([
        { status: 'broken', chatId: OWNER.id, statusChangedAt: new Date(at(5)) },
      ]);
      const statuses = await db
        .select({ kind: notificationMessages.kind, status: notificationMessages.status })
        .from(notificationMessages)
        .orderBy(asc(notificationMessages.id));
      expect(statuses).toStrictEqual([
        { kind: 'link_confirmation', status: 'sent' },
        { kind: 'alert', status: 'failed' },
      ]);
      expect(await db.select({ kind: incidents.kind }).from(incidents)).toStrictEqual([
        { kind: 'telegram_link_broken' },
      ]);
    });

    it("[TEL-37] reads a stranger's block of the bot as a stranger's update, the link left linked", async () => {
      await linkOwner();

      expect(await processBody(fake.block(STRANGER))).toBe('stranger');
      expect(await link()).toMatchObject([{ status: 'linked', chatId: OWNER.id }]);
      expect(await db.select().from(incidents)).toStrictEqual([]);
    });

    it('[TEL-31] claims an update without a readable chat, and does nothing else', async () => {
      const update = { kind: 'other', updateId: 3, chat: null } as const;

      const outcomes = [
        await loaded.notifications.processUpdate(db, bot, update),
        await loaded.notifications.processUpdate(db, bot, update),
      ];

      expect(outcomes).toStrictEqual(['no_chat', 'already_handled']);
      expect(await link()).toMatchObject([{ lastUpdateId: 3, lastUpdateAt: new Date(NOW) }]);
      expect(await db.select().from(journalEntries)).toStrictEqual([]);
    });
  });
});
