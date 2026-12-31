import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  journalEntries,
  journalTechnicalDetails,
  parameterOverrides,
  quotaHolds,
} from '@/lib/db';
import { logger } from '@/lib/log';
import { createFakeTelegram } from '@/lib/telegram';
import { DATABASE_TEST_TIMEOUT_MS, insertTelegramLink } from '@/lib/testing';
import { fixedClock, installFakeClock, now, toEpochMs } from '@/lib/time';

import { deleteMessagesWith } from './delete-messages';
import { callBotForOwner } from './queries';

import type { SentMessage } from './delete-messages';
import type { Database } from '@/lib/db';
import type { CallContext, FakeTelegram, Telegram, TelegramError } from '@/lib/telegram';
import type { Clock, EpochMs, FixedClock } from '@/lib/time';

const T0 = toEpochMs(Date.UTC(2026, 10, 21, 9));
const SECOND_MS = 1000;
const MINUTE_MS = 60_000;
const DELETABLE_MS = 48 * 3_600_000;
const LIST_BUDGET_MS = 120_000;
const REQUEST_BUDGET_MS = 10_000;
// The time a call to send may take through the fake, far more than it needs.
const SEND_BUDGET_MS = 60_000;
// The longest that a read made during a request may take, far more than it needs.
const READ_WAIT_MS = 5000;
// Past the one wait of a held-back call, before a second wait would end.
const AFTER_ONE_WAIT_MS = 1500;
const CHAT = 700_000_101;
const OTHER_CHAT = 700_000_202;
const TELEGRAM_ID = 912_345_678;
const PER_SECOND = 'quotas.telegram.messagesPerSecond';
// Where the process keeps its one fake.
const SHARED_FAKE = Symbol.for('egoscope.telegram.fake');
const NOT_CONFIGURED = { ok: false, error: { kind: 'not_configured' } } as const;
const NOTHING = { deletedCount: 0, refused: [], unreachable: [] };

const FAILURES: readonly TelegramError[] = [
  { kind: 'unreachable' },
  { kind: 'timeout' },
  { kind: 'rate_limited', retryAfterMs: 5000 },
  { kind: 'blocked' },
  { kind: 'chat_not_found' },
  { kind: 'unauthorized' },
  { kind: 'bot_deactivated' },
];

/** The context of a send, whose deadline follows the clock that it runs on. */
const sendContext = (): CallContext => ({
  deadline: toEpochMs(now() + SEND_BUDGET_MS),
  signal: new AbortController().signal,
});

/** A clock that runs from `at` at the pace of the machine's, for a wait that the code makes. */
const runningClock = (at: EpochMs): Clock => {
  const startedAt = performance.now();
  return { now: () => toEpochMs(at + Math.floor(performance.now() - startedAt)) };
};

/** What the outcome says of a message that stays in the chat. */
const left = ({ sentAt, isDigest }: SentMessage) => ({ sentAt, isDigest });

describe('the deletion of sent Telegram messages', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let fake: FakeTelegram;
  let clock: FixedClock;
  let restoreClock: () => void;
  let sentCount: number;

  const setClock = (next: Clock) => {
    restoreClock();
    restoreClock = installFakeClock(next);
  };
  const moveTo = (at: number) => {
    clock = fixedClock(toEpochMs(at));
    setClock(clock);
  };
  /** Sends a message at `at` through the fake and gives it as the withdrawal reads it. */
  const sendAt = async (at: number, { chat = CHAT, isDigest = false } = {}) => {
    moveTo(at);
    const sent = await fake.sendMessage(sendContext(), { chat, text: 'An invented message' });
    if (!sent.ok) {
      throw new Error(sent.error.kind);
    }
    sentCount += 1;
    const messageId = 5000 + sentCount;
    const telegramMessageId = sent.value.messageId;
    return { messageId, chatId: chat, telegramMessageId, sentAt: toEpochMs(at), isDigest };
  };
  const inbox = (chat = CHAT) => fake.inbox(chat).map(({ messageId }) => messageId);
  const run = async (sent: readonly SentMessage[]) =>
    deleteMessagesWith(db, { ok: true, bot: fake }, sent);
  const spyOnDelete = () => {
    const real: Telegram['deleteMessage'] = fake.deleteMessage;
    return { real, spy: vi.spyOn(fake, 'deleteMessage') };
  };

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    restoreClock = installFakeClock(fixedClock(T0));
    moveTo(T0);
    sentCount = 0;
    fake = createFakeTelegram();
    fake.deliver({ id: CHAT, type: 'private' }, 'Start');
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TEL-38] [CL-TEL-09] counts the deleted and the gone, and lists apart the refused and the unreachable', async () => {
    const struck = await sendAt(T0);
    const gone = await sendAt(T0 + MINUTE_MS);
    const old = await sendAt(T0 + 2 * MINUTE_MS, { isDigest: true });
    await fake.deleteMessage(sendContext(), { chat: CHAT, messageId: gone.telegramMessageId });
    const recent = await sendAt(T0 + 2 * MINUTE_MS + DELETABLE_MS);
    fake.failNext('deleteMessage', [{ kind: 'unreachable' }]);

    expect(await run([struck, recent, gone, old])).toStrictEqual({
      deletedCount: 2,
      refused: [{ sentAt: T0 + 2 * MINUTE_MS, isDigest: true }],
      unreachable: [{ sentAt: T0, isDigest: false }],
    });
    expect(inbox()).toStrictEqual([struck.telegramMessageId, old.telegramMessageId]);
  });

  it('[TEL-38] [CL-TEL-09] asks for a message whatever its age, and lists the refused in the order given', async () => {
    const older = await sendAt(T0 - MINUTE_MS, { isDigest: true });
    const atLimit = await sendAt(T0);
    const within = await sendAt(T0 + 1);
    moveTo(T0 + DELETABLE_MS);
    const { spy } = spyOnDelete();

    expect(await run([atLimit, within, older])).toStrictEqual({
      deletedCount: 1,
      refused: [left(atLimit), left(older)],
      unreachable: [],
    });
    expect(spy).toHaveBeenCalledTimes(3);
    expect(inbox()).toStrictEqual([older.telegramMessageId, atLimit.telegramMessageId]);
  });

  it.each(FAILURES)(
    '[CL-TEL-09] asks once for a message that fails with $kind',
    async (failure) => {
      const message = await sendAt(T0);
      fake.failNext('deleteMessage', [failure]);
      const { spy } = spyOnDelete();

      expect(await run([message])).toStrictEqual({ ...NOTHING, unreachable: [left(message)] });
      expect(spy).toHaveBeenCalledOnce();
    },
  );

  it('[CL-TEL-09] still asks for the messages that follow a failed request', async () => {
    const first = await sendAt(T0);
    const second = await sendAt(T0 + MINUTE_MS, { isDigest: true });
    const third = await sendAt(T0 + 2 * MINUTE_MS);
    const { real, spy } = spyOnDelete();
    spy.mockImplementationOnce(real).mockImplementationOnce(async (context, request) => {
      fake.failNext('deleteMessage', [{ kind: 'unreachable' }]);
      return real(context, request);
    });

    expect(await run([first, second, third])).toStrictEqual({
      deletedCount: 2,
      refused: [],
      unreachable: [left(second)],
    });
    expect(spy).toHaveBeenCalledTimes(3);
    expect(inbox()).toStrictEqual([second.telegramMessageId]);
  });

  it('[CL-TEL-09] leaves unasked the messages that a refusal for quota holds back', async () => {
    const sent = [await sendAt(T0), await sendAt(T0 + 1), await sendAt(T0 + 2)];
    setClock(runningClock(toEpochMs(T0 + MINUTE_MS)));
    fake.failNext('deleteMessage', [{ kind: 'rate_limited', retryAfterMs: 5000 }]);
    const { spy } = spyOnDelete();

    expect(await run(sent)).toStrictEqual({
      ...NOTHING,
      unreachable: sent.map((message) => left(message)),
    });
    expect(spy).toHaveBeenCalledOnce();
  });

  /** Sends one counted message in the second that the limit of one message a second allows. */
  const takeTheSecond = async () => {
    await db.insert(parameterOverrides).values({ parameterKey: PER_SECOND, value: 1 });
    const sent = await callBotForOwner(db, 1, async () =>
      fake.sendMessage(sendContext(), { chat: CHAT, text: 'An invented message' }),
    );
    if (!sent.ok) {
      throw new Error(sent.error.kind);
    }
    const { messageId } = sent.value;
    return {
      messageId: 5001,
      chatId: CHAT,
      telegramMessageId: messageId,
      sentAt: T0,
      isDigest: false,
    };
  };

  it('[TEL-38] waits for the end of the second that the quota counts, then asks once', async () => {
    setClock(runningClock(T0));
    const message = await takeTheSecond();
    const askedAt: EpochMs[] = [];
    const { real, spy } = spyOnDelete();
    spy.mockImplementation(async (context, request) => {
      askedAt.push(now());
      return real(context, request);
    });

    expect(await run([message])).toStrictEqual({ ...NOTHING, deletedCount: 1 });
    expect(spy).toHaveBeenCalledOnce();
    expect(askedAt[0]).toBeGreaterThanOrEqual(T0 + SECOND_MS);
  });

  it('[CL-TEL-09] tries a held back request once more, and no third time', async () => {
    const message = await takeTheSecond();
    const { spy } = spyOnDelete();
    // The second ends only after the one wait: a third try would be let through.
    const timer = setTimeout(() => {
      clock.advance(SECOND_MS);
    }, AFTER_ONE_WAIT_MS);
    onTestFinished(() => {
      clearTimeout(timer);
    });

    expect(await run([message])).toStrictEqual({ ...NOTHING, unreachable: [left(message)] });
    expect(spy).toHaveBeenCalledTimes(0);
  });

  it('[CL-TEL-09] asks for each message in the chat it was sent to, in the order given', async () => {
    fake.deliver({ id: OTHER_CHAT, type: 'private' }, 'Start');
    await insertTelegramLink(db, { overrides: { chatId: OTHER_CHAT } });
    const first = await sendAt(T0);
    const second = await sendAt(T0 + MINUTE_MS, { chat: OTHER_CHAT });
    const third = await sendAt(T0 + 2 * MINUTE_MS);
    const { spy } = spyOnDelete();

    expect(await run([third, first, second])).toStrictEqual({ ...NOTHING, deletedCount: 3 });
    expect(spy.mock.calls.map(([, request]) => request)).toStrictEqual([
      { chat: CHAT, messageId: third.telegramMessageId },
      { chat: CHAT, messageId: first.telegramMessageId },
      { chat: OTHER_CHAT, messageId: second.telegramMessageId },
    ]);
    expect([inbox(CHAT), inbox(OTHER_CHAT)]).toStrictEqual([[], []]);
  });

  it('[CL-TEL-09] lists every message as unreachable without a bot, in the order given', async () => {
    const first = await sendAt(T0 + MINUTE_MS, { isDigest: true });
    const second = await sendAt(T0);
    const third = await sendAt(T0 + 2 * MINUTE_MS);

    expect(await deleteMessagesWith(db, NOT_CONFIGURED, [first, second, third])).toStrictEqual({
      ...NOTHING,
      unreachable: [
        { sentAt: T0 + MINUTE_MS, isDigest: true },
        { sentAt: T0, isDigest: false },
        { sentAt: T0 + 2 * MINUTE_MS, isDigest: false },
      ],
    });
  });

  it('[CL-TEL-09] asks for nothing when there is no message', async () => {
    const { spy } = spyOnDelete();

    expect(await run([])).toStrictEqual(NOTHING);
    expect(spy).toHaveBeenCalledTimes(0);
  });

  it.each([
    { spentMs: LIST_BUDGET_MS - 1, deletedCount: 2, requests: 2 },
    { spentMs: LIST_BUDGET_MS, deletedCount: 1, requests: 1 },
  ])(
    '[CL-TEL-09] asks $requests of two messages when the first takes $spentMs ms of the budget',
    async ({ spentMs, deletedCount, requests }) => {
      const sent = [await sendAt(T0), await sendAt(T0)];
      const { real, spy } = spyOnDelete();
      spy.mockImplementationOnce(async (context, request) => {
        const answer = await real(context, request);
        clock.advance(spentMs);
        return answer;
      });

      expect(await run(sent)).toStrictEqual({
        ...NOTHING,
        deletedCount,
        unreachable: sent.slice(deletedCount).map((message) => left(message)),
      });
      expect(spy).toHaveBeenCalledTimes(requests);
      // The deadline of a request never passes the end of the budget of the list.
      expect(spy.mock.calls.at(1)?.[0].deadline).toBe(
        requests === 2 ? T0 + LIST_BUDGET_MS : undefined,
      );
    },
  );

  it.each([
    { waitedMs: REQUEST_BUDGET_MS, deletedCount: 1 },
    { waitedMs: REQUEST_BUDGET_MS - 1, deletedCount: 2 },
  ])(
    '[CL-TEL-09] gives up a request $waitedMs ms old, and asks for the next one',
    async ({ waitedMs, deletedCount }) => {
      const sent = [await sendAt(T0), await sendAt(T0)];
      const { real, spy } = spyOnDelete();
      spy.mockImplementationOnce(async (context, request) => {
        clock.advance(waitedMs);
        return real(context, request);
      });

      expect(await run(sent)).toStrictEqual({
        ...NOTHING,
        deletedCount,
        unreachable: sent.slice(0, 2 - deletedCount).map((message) => left(message)),
      });
      expect(spy).toHaveBeenCalledTimes(2);
    },
  );

  it('[CL-TEL-09] gives each request a deadline and an abort signal of ten seconds of its own', async () => {
    const sent = [await sendAt(T0), await sendAt(T0)];
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const { real, spy } = spyOnDelete();
    spy.mockImplementationOnce(async (context, request) => {
      const answer = await real(context, request);
      clock.advance(SECOND_MS);
      return answer;
    });

    await run(sent);

    const contexts = spy.mock.calls.map(([context]) => context);
    expect(contexts.map(({ deadline }) => deadline)).toStrictEqual([
      T0 + REQUEST_BUDGET_MS,
      T0 + SECOND_MS + REQUEST_BUDGET_MS,
    ]);
    expect(timeout.mock.calls).toStrictEqual([[REQUEST_BUDGET_MS], [REQUEST_BUDGET_MS]]);
    expect(contexts.map(({ signal }) => signal)).toStrictEqual(
      timeout.mock.results.map((result): unknown => result.value),
    );
  });

  it.each([...FAILURES, { kind: 'delete_refused' } as const])(
    '[CL-TRV-31] [CL-DSN-13] leaves no journal entry, identifier or log line after $kind',
    async (failure) => {
      const logs = (['debug', 'info', 'warn', 'error'] as const).map((level) =>
        vi.spyOn(logger, level).mockImplementation(() => undefined),
      );
      fake.failNext('deleteMessage', [failure]);

      await run([
        {
          messageId: 5001,
          chatId: CHAT,
          telegramMessageId: TELEGRAM_ID,
          sentAt: T0,
          isDigest: false,
        },
      ]);

      const entries = await db.select().from(journalEntries);
      const details = await db.select().from(journalTechnicalDetails);
      expect(
        entries.filter(({ messageKey }) => messageKey === 'service_call_failed'),
      ).toStrictEqual([]);
      const written = JSON.stringify([entries, details]);
      expect(written).not.toContain(String(TELEGRAM_ID));
      expect(written).not.toContain(String(CHAT));
      expect(logs.map(({ mock }) => mock.calls.length)).toStrictEqual([0, 0, 0, 0]);
    },
  );

  it('[TEL-38] [CL-DSN-13] asks outside any transaction and holds nothing on the count', async () => {
    const message = await sendAt(T0);
    const holds: unknown[] = [];
    const { real, spy } = spyOnDelete();
    spy.mockImplementation(async (context, request) => {
      // A transaction left open around the request would hold this read until the request ends.
      const held = new Promise((resolve) => {
        setTimeout(resolve, READ_WAIT_MS, 'held');
      });
      holds.push(await Promise.race([db.select().from(quotaHolds), held]));
      return real(context, request);
    });

    expect(await run([message])).toStrictEqual({ ...NOTHING, deletedCount: 1 });
    expect(holds).toStrictEqual([[]]);
  });

  it('[TEL-38] deletes through the bot of the configuration, and without one reaches no message', async () => {
    vi.stubGlobal(SHARED_FAKE, undefined);
    vi.resetModules();
    const unconfigured = await import('.');
    const message = await sendAt(T0);

    expect(await unconfigured.deleteMessagesAbout(db, [message])).toStrictEqual({
      ...NOTHING,
      unreachable: [left(message)],
    });

    vi.stubEnv('EGOSCOPE_FAKES', 'telegram');
    vi.resetModules();
    const configured = await import('.');
    const port = await import('@/lib/telegram');
    fake = port.fakeTelegram();
    fake.deliver({ id: CHAT, type: 'private' }, 'Start');
    const held = await sendAt(T0);

    expect(await configured.deleteMessagesAbout(db, [held])).toStrictEqual({
      ...NOTHING,
      deletedCount: 1,
    });
    expect(inbox()).toStrictEqual([]);
  });
});
