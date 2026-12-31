import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { backtestRequests, games, telegramLinks } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertMessage,
  insertEventType,
  insertLeagueSeason,
  insertMessageFact,
  insertNotificationDailyCount,
  insertNotificationMessage,
  insertPlayer,
  insertRequestMessage,
  insertTelegramLink,
  leaguePlayerId,
  setOwnerParam,
  teamOneGameOn,
} from '@/lib/testing';
import { toEpochMs, toIsoDate } from '@/lib/time';

import { APP_BASE_URL, CHAT, openDelivery, traceOf } from './delivery-send-harness';

import type { NotificationMessageRow as Row } from './types';
import type { TelegramError } from '@/lib/telegram';
import type { EpochMs } from '@/lib/time';

// One message from its lock to its record. The rules have their cases in the tests of the files
// that hold them: here, a test proves that each is applied, at its place and on the right values.

/** An instant of the night of 14 December 2026 or of the day around it, in Paris, an hour ahead of UTC. */
const paris = (day: number, hour: number, minute = 0): EpochMs =>
  toEpochMs(Date.UTC(2026, 11, day, hour - 1, minute));

// The default quiet hours run from 23:00 to 08:00 in Paris.
const NIGHT = paris(14, 23, 30);
const NOON = paris(14, 12);
const QUIET_END = paris(15, 8);
const GAME_IN_THE_NIGHT = paris(15, 1, 30);
const DAY = toIsoDate('2026-12-14');
const DEFAULT_CAP = 20;
const RATE_LIMITED = { kind: 'rate_limited', retryAfterMs: 90_000 } as const;
// One character more than the table of messages records, before anything else the text says.
const TOO_LONG = 4097;
const P01 = leaguePlayerId('p01');
const NO_QUIET_HOURS = { start: '23:00', end: '23:00' };
const SENT = { kind: 'sent' };
const CAPPED = { status: 'discarded', discardReason: 'daily_cap' };
const URGENT_TITLE = '<b>Egoscope · Urgent backtest to do — Ansel Varga</b>';
const TITLE = '<b>Egoscope · Backtest to do — Ansel Varga</b>';
const LINK_LOCK = /^select .* from "telegram_links" for update$/u;
const REQUEST = 'the request to Telegram';

/** What Vitest lends the harness. */
const RUNNER: Parameters<typeof openDelivery>[0] = {
  resetModules: () => vi.resetModules(),
  stubEnv: (name, value) => vi.stubEnv(name, value),
  silence: (logger, level) =>
    vi.spyOn(logger, level).mockImplementation(() => undefined).mock.calls,
};
type Entries = readonly (readonly [string, number | null])[];
/** A send that made no message leave: what it returned and the entries it wrote. */
const unsent = (outcome: object, entries: Entries = []) => ({
  outcome,
  entries,
  used: 0,
  received: [],
});
const LEFT_ALONE = unsent({ kind: 'left_alone' });
const discarded = (id: number) =>
  unsent({ kind: 'discarded' }, [['telegram_message_discarded', id]]);
/** The failure `error` of the message `messageId`, as `sendOne` returns it. */
const failure = (error: TelegramError, messageId: number, httpRequests = 1) => ({
  kind: 'failed',
  error,
  httpRequests,
  messageId,
  chat: CHAT.id,
});

describe('the send of one message', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let on: Awaited<ReturnType<typeof openDelivery>>;

  beforeEach(async () => {
    on = await openDelivery(RUNNER, NOON);
    onTestFinished(on.close);
    await insertEventType(on.db);
    await insertPlayer(on.db);
    await insertTelegramLink(on.db, { overrides: { chatId: CHAT.id } });
  }, DATABASE_TEST_TIMEOUT_MS);

  const message = async (kind: Row['kind'], overrides: Partial<Row> = {}) =>
    insertNotificationMessage(on.db, { overrides: { kind, ...overrides } });
  const request = async (options: Partial<Parameters<typeof insertRequestMessage>[1]> = {}) =>
    insertRequestMessage(on.db, { playerId: P01, ...options });
  /** A request message whose request was canceled since. */
  const canceledRequest = async () => {
    const written = await request();
    await on.db
      .update(backtestRequests)
      .set({ status: 'canceled', canceledAt: new Date(NOON) })
      .where(eq(backtestRequests.id, written.request.id));
    return written;
  };
  /** A game of the league, moved to `startsAt`, its time to be determined when `isStartTimeTbd`. */
  const gameAt = async (startsAt: EpochMs, isStartTimeTbd = false) => {
    await insertLeagueSeason(on.db, '2026-27');
    const { gameId } = await teamOneGameOn(on.db, '2026-11-10');
    const set = { scheduledStartAt: new Date(startsAt), isStartTimeTbd };
    await on.db.update(games).set(set).where(eq(games.id, gameId));
    return gameId;
  };
  /** An alert whose profile values are not in, so that it cannot be composed. */
  const pendingAlert = async (startsAt: EpochMs) => {
    const gameId = await gameAt(startsAt);
    return insertAlertMessage(on.db, { playerId: P01, gameId, isProfilePending: true });
  };
  const reachCap = async () =>
    insertNotificationDailyCount(on.db, { capDay: DAY, overrides: { sentCount: DEFAULT_CAP } });
  /** Runs `before` at each request to the bot, which then sends as it does. */
  const beforeRequest = (before: () => void) => {
    const send = on.bot.sendMessage;
    vi.spyOn(on.bot, 'sendMessage').mockImplementation(async (...call) => {
      before();
      return send(...call);
    });
  };
  const follow = (statement?: Parameters<typeof traceOf>[1]) => {
    const trace = traceOf(on.db, statement);
    vi.spyOn(on.db, 'transaction').mockImplementation(trace.transaction);
    return trace;
  };

  it("[TEL-33] [TEL-34] [DSN-31] sends to the linked chat and records the instant, the text, the owner's day and one entry", async () => {
    // 00:30 on 15 December in Paris
    const at = toEpochMs(Date.UTC(2026, 11, 14, 23, 30));
    on.moveTo(at);
    await setOwnerParam(on.db, 'notifications.quietHours', NO_QUIET_HOURS);
    const { message: held, request: asked } = await request();
    const before = await on.state();

    const sending = await on.send(held.id);

    const [received] = on.bot.inbox(CHAT.id);
    expect(sending).toStrictEqual({
      outcome: SENT,
      entries: [['telegram_message_sent', held.id]],
      used: 1,
      received: [expect.stringContaining(`${APP_BASE_URL}/backtests/${String(asked.id)}`)],
    });
    const delivery = {
      status: 'sent',
      sentAt: new Date(at),
      text: received?.text,
      chatId: CHAT.id,
      telegramMessageId: received?.messageId,
    };
    const { messages, link } = await on.state();
    expect(messages).toStrictEqual([{ ...held, ...delivery }]);
    expect(link).toStrictEqual([{ ...before.link[0], lastSuccessfulSendAt: new Date(at) }]);
    expect(await on.counts()).toStrictEqual([['2026-12-15', 1]]);
    expect(await on.leaks(sending.outcome)).toStrictEqual([]);
  });

  it.each<Partial<Row>>([
    { status: 'sent', sentAt: new Date(NOON), text: 'Sent.', chatId: 7, telegramMessageId: 8 },
    { status: 'deferred', scheduledSendAt: new Date(NOON) },
    { status: 'grouped' },
    { status: 'discarded', discardReason: 'moot' },
    {
      status: 'failed',
      attemptCount: 1,
      firstFailureAt: new Date(NOON),
      lastFailureAt: new Date(NOON),
      lastFailureKind: 'temporary',
    },
  ])('[TEL-33] leaves a message alone when it is $status', async (overrides) => {
    const { message: held } = await request({ overrides });
    const before = await on.state();

    expect(await on.send(held.id)).toStrictEqual(LEFT_ALONE);
    expect(await on.state()).toStrictEqual(before);
  });

  it.each([
    ['is broken', [{ status: 'broken', chatId: CHAT.id }]],
    ['awaits its chat', [{ status: 'awaiting_confirmation', chatId: null, linkedAt: null }]],
    ['does not exist', []],
  ] as const)('[DSN-31] leaves a message alone when the link %s', async (_, links) => {
    const { message: held } = await request();
    await on.db.delete(telegramLinks).where(eq(telegramLinks.id, 1));
    for (const overrides of links) {
      await insertTelegramLink(on.db, { overrides });
    }
    const before = await on.state();

    expect(await on.send(held.id)).toStrictEqual(LEFT_ALONE);
    expect(await on.state()).toStrictEqual(before);
  });

  it('[TEL-16] with the master switch off, sends the link confirmation and not an alert, which ends discarded', async () => {
    on.moveTo(NIGHT);
    await setOwnerParam(on.db, 'notifications.enabled', false);
    const alert = await message('alert');
    const confirmation = await message('link_confirmation');

    const { entries } = discarded(alert.id);
    expect(await on.send(alert.id)).toStrictEqual({ ...LEFT_ALONE, entries });
    const suspended = { status: 'discarded', discardReason: 'notifications_suspended' };
    expect(await on.message(alert.id)).toStrictEqual({ ...alert, ...suspended });
    expect(await on.send(confirmation.id)).toStrictEqual({
      outcome: SENT,
      entries: [['telegram_service_message_sent', confirmation.id]],
      used: 1,
      received: [expect.stringContaining('<b>Egoscope · Telegram linked</b>')],
    });
  });

  it('[TEL-23] discards a message whose facts have all stopped holding, with its entry', async () => {
    const { message: held } = await canceledRequest();

    const sending = await on.send(held.id);

    expect(sending).toStrictEqual(discarded(held.id));
    const moot = { status: 'discarded', discardReason: 'moot' };
    expect(await on.message(held.id)).toStrictEqual({ ...held, ...moot });
    expect(await on.leaks(sending.outcome)).toStrictEqual([]);
  });

  it('[TEL-23] sends a request whose game has started, saying so', async () => {
    const { message: held } = await request({ gameId: await gameAt(NOON) });

    const mention = 'the game has started; the request is still useful for the profile';
    const { received } = await on.send(held.id);
    expect(received).toStrictEqual([expect.stringContaining(mention)]);
  });

  it.each([
    { name: 'without a game', startsAt: null, isUrgent: false },
    { name: 'stored as urgent whose game has started', startsAt: paris(14, 23) },
    { name: 'stored as urgent whose game has no time yet', startsAt: paris(15, 2), isTbd: true },
  ])(
    '[TEL-20] [TEL-21] defers to 08:00, at 23:30, a request $name',
    async ({ startsAt, isTbd, isUrgent = true }) => {
      on.moveTo(NIGHT);
      const gameId = startsAt === null ? null : await gameAt(startsAt, isTbd);
      const { message: held } = await request({ gameId, overrides: { isUrgent } });

      const sending = await on.send(held.id);

      const entries: Entries = [['telegram_message_deferred', held.id]];
      expect(sending).toStrictEqual(unsent({ kind: 'deferred' }, entries));
      const deferred = { status: 'deferred', scheduledSendAt: new Date(QUIET_END) };
      expect(await on.message(held.id)).toStrictEqual({ ...held, ...deferred, isUrgent: false });
      expect(await on.leaks(sending.outcome)).toStrictEqual([]);
    },
  );

  it.each([
    { name: 'as urgent at 23:30', at: NIGHT, startsAt: GAME_IN_THE_NIGHT, isUrgent: true },
    { name: 'as any other at 08:30', at: paris(15, 8, 30), startsAt: paris(15, 10) },
  ])(
    '[TEL-20] [TEL-21] sends $name a request stored otherwise, its game still to come',
    async ({ at, startsAt, isUrgent = false }) => {
      on.moveTo(at);
      const gameId = await gameAt(startsAt);
      const { message: held } = await request({ gameId, overrides: { isUrgent: !isUrgent } });

      const received = [expect.stringContaining(isUrgent ? URGENT_TITLE : TITLE)];
      expect(await on.send(held.id)).toMatchObject({ outcome: SENT, received });
      expect(await on.message(held.id)).toMatchObject({ status: 'sent', isUrgent });
    },
  );

  it('[TEL-20] leaves alone a second quiet-hours digest for the same end, and the next call works', async () => {
    on.moveTo(NIGHT);
    const taken = { status: 'deferred', scheduledSendAt: new Date(QUIET_END) } as const;
    await message('quiet_hours_digest', taken);
    const second = await message('quiet_hours_digest');
    const proposal = await message('new_type_proposal');
    const before = await on.state();

    expect(await on.send(second.id)).toStrictEqual(LEFT_ALONE);
    expect(await on.state()).toStrictEqual(before);
    expect(await on.send(proposal.id)).toMatchObject({ outcome: { kind: 'deferred' } });
  });

  it('[TEL-21] gives the reason of an alert that cannot be composed, its urgency alone written', async () => {
    on.moveTo(NIGHT);
    const { message: held } = await pendingAlert(GAME_IN_THE_NIGHT);
    const reason = 'profile_pending';

    expect(await on.send(held.id)).toStrictEqual(unsent({ kind: 'not_composed', reason }));
    expect(await on.message(held.id)).toStrictEqual({ ...held, isUrgent: true });
  });

  it('[TEL-22] [CA-TEL-17] sends the cap message in the place of the 21st message, urgent as it is, then nothing', async () => {
    on.moveTo(NIGHT);
    await insertPlayer(on.db, { source: 'p02' });
    const gameId = await gameAt(GAME_IN_THE_NIGHT);
    const { message: first } = await request({ gameId });
    const { message: second } = await request({ playerId: leaguePlayerId('p02'), gameId });
    await reachCap();

    const sending = await on.send(first.id);

    const cap = await on.capMessage();
    expect(sending).toStrictEqual({
      outcome: SENT,
      entries: [
        ['telegram_message_discarded', first.id],
        ['telegram_daily_cap_reached', null],
        ['telegram_service_message_sent', cap?.id],
      ],
      used: 1,
      received: [expect.stringContaining('20 messages sent today. Nothing more will be sent')],
    });
    const [text] = sending.received;
    const sent = { status: 'sent', sentAt: new Date(NIGHT), text, chatId: CHAT.id };
    expect(cap).toMatchObject({ ...sent, capDay: DAY });
    expect(await on.send(second.id)).toStrictEqual(discarded(second.id));
    const { messages } = await on.state();
    const replaced = [first, second].map((row) => ({ ...row, isUrgent: true, ...CAPPED }));
    expect(messages).toStrictEqual([...replaced, cap]);
    expect(await on.counts()).toStrictEqual([[DAY, DEFAULT_CAP]]);
  });

  it.each([
    { name: 'waits at 23:30', at: NIGHT, status: 'deferred', write: async () => request() },
    { name: 'has nothing left to say', at: NOON, status: 'discarded', write: canceledRequest },
    {
      name: 'cannot be composed',
      at: NOON,
      status: 'to_send',
      write: async () => pendingAlert(QUIET_END),
    },
  ])(
    '[TEL-22] writes no cap message at the cap for one that $name',
    async ({ at, status, write }) => {
      on.moveTo(at);
      const { message: held } = await write();
      await reachCap();

      expect(await on.send(held.id)).toMatchObject({ used: 0, received: [] });
      const { messages } = await on.state();
      expect(messages).toMatchObject([
        { id: held.id, status, discardReason: status === 'discarded' ? 'moot' : null },
      ]);
    },
  );

  it('[TEL-22] keeps a cap message that fails to send, and the next call on it sends it', async () => {
    const { message: held } = await request();
    await reachCap();
    on.bot.failNext('sendMessage', [{ kind: 'unreachable' }]);

    const failing = await on.send(held.id);

    const cap = await on.capMessage();
    const capId = cap?.id ?? 0;
    expect(failing).toStrictEqual(
      unsent(failure({ kind: 'unreachable' }, capId), [
        ['telegram_message_discarded', held.id],
        ['telegram_daily_cap_reached', null],
        ['service_call_failed', null],
      ]),
    );
    expect(await on.message(held.id)).toStrictEqual({ ...held, ...CAPPED });
    expect(cap).toMatchObject({ status: 'to_send', capDay: DAY, attemptCount: 0, text: null });
    expect(await on.send(capId)).toMatchObject({ outcome: SENT, used: 1 });
    expect(await on.counts()).toStrictEqual([[DAY, DEFAULT_CAP]]);
  });

  it.each<{ error: TelegramError; httpRequests: number; key?: string; signal?: AbortSignal }>([
    { error: { kind: 'timeout' }, httpRequests: 1, key: 'service_call_failed' },
    { error: RATE_LIMITED, httpRequests: 1, key: 'incident_opened' },
    { error: { kind: 'blocked' }, httpRequests: 1 },
    { error: { kind: 'aborted' }, httpRequests: 1 },
    // a signal that has already aborted stops the call before the scripted failure
    { error: { kind: 'aborted' }, httpRequests: 0, signal: AbortSignal.abort() },
  ])(
    'returns the failure $error.kind, $httpRequests request made, and leaves the message as it was',
    async ({ error, httpRequests, key, signal = new AbortController().signal }) => {
      const { message: held } = await request();
      on.bot.failNext('sendMessage', [error]);

      const sending = await on.send(held.id, { signal });

      const entries: Entries = key === undefined ? [] : [[key, null]];
      expect(sending).toStrictEqual(unsent(failure(error, held.id, httpRequests), entries));
      expect(await on.message(held.id)).toStrictEqual(held);
      expect(await on.leaks(sending.outcome)).toStrictEqual([]);
    },
  );

  it('fails as too long, without a request, a text that the table would refuse', async () => {
    const type = { id: 'long-proposal', name: 'x'.repeat(TOO_LONG), status: 'proposed' } as const;
    await insertEventType(on.db, type);
    const held = await message('new_type_proposal');
    await insertMessageFact(on.db, { message: held, overrides: { eventTypeId: type.id } });

    expect(await on.send(held.id)).toStrictEqual(unsent(failure({ kind: 'too_long' }, held.id, 0)));
    expect(await on.message(held.id)).toStrictEqual(held);
  });

  it('gives the instant until which the quota holds the send back, and writes nothing', async () => {
    const { message: held } = await request();
    on.bot.failNext('sendMessage', [RATE_LIMITED]);
    await on.send(held.id);
    const before = await on.state();

    const availableAt = NOON + RATE_LIMITED.retryAfterMs;
    expect(await on.send(held.id)).toStrictEqual(unsent({ kind: 'held_back', availableAt }));
    expect(await on.state()).toStrictEqual(before);
  });

  it.each([
    { name: 'after Telegram delivered it', isDelivered: true, copies: 2 },
    { name: 'before Telegram delivered it', isDelivered: false, copies: 1 },
  ])(
    '[TEL-17] leaves the message as it was when the run stops $name, and the next call sends it',
    async ({ isDelivered, copies }) => {
      const { message: held } = await request();
      const before = await on.state();
      const stop = new Error('The function was stopped.');
      const send = on.bot.sendMessage;
      vi.spyOn(on.bot, 'sendMessage').mockImplementationOnce(async (...call) => {
        if (isDelivered) {
          await send(...call);
        }
        throw stop;
      });

      await expect(on.send(held.id)).rejects.toBe(stop);

      expect(await on.state()).toStrictEqual(before);
      expect(await on.send(held.id)).toMatchObject({ outcome: SENT });
      expect(on.bot.inbox(CHAT.id)).toHaveLength(copies);
      expect(await on.counts()).toStrictEqual([[DAY, 1]]);
    },
  );

  it('[TEL-22] takes the instant and the day once the link is held, not after the answer', async () => {
    // a second and a half before midnight in Paris
    const start = toEpochMs(paris(15, 0) - 1500);
    on.moveTo(start);
    await setOwnerParam(on.db, 'notifications.quietHours', NO_QUIET_HOURS);
    const { message: held } = await request();
    follow((statement) => {
      if (LINK_LOCK.test(statement)) {
        on.clock.advance(1000);
      }
    });
    beforeRequest(() => {
      on.clock.advance(2000);
    });

    await on.send(held.id);

    const sentAt = new Date(start + 1000);
    expect(await on.state()).toMatchObject({
      messages: [{ status: 'sent', sentAt }],
      link: [{ lastSuccessfulSendAt: sentAt }],
      counts: [{ capDay: DAY, sentCount: 1 }],
    });
  });

  it('[TEL-16] [TEL-22] holds the link, discards what the settings refuse, holds the message then the day, sends and records, in one transaction', async () => {
    await message('incident_start');
    const { message: held } = await request();
    await setOwnerParam(on.db, 'notifications.category.incidents', false);
    const trace = follow();
    beforeRequest(() => {
      trace.mark(REQUEST);
    });

    await on.send(held.id);

    const statements = trace.lists.find((list) => list.some((each) => LINK_LOCK.test(each))) ?? [];
    const places = [
      LINK_LOCK,
      // the first statement on the messages, which discards or locks what the settings refuse
      /"notification_messages"/u,
      /^select .* from "notification_messages" where "notification_messages"\."id" = \$1 for update$/u,
      /^insert into "notification_daily_counts" /u,
      new RegExp(`^${REQUEST}$`, 'u'),
      /^update "notification_messages" set "status" = \$1, .*"sent_at" = /u,
    ].map((pattern) => statements.findIndex((each) => pattern.test(each)));
    expect(places).not.toContain(-1);
    expect(places).toStrictEqual([...new Set(places)].toSorted((left, right) => left - right));
  });
});
