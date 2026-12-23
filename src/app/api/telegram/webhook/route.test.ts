import { asc } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, journalEntries, telegramLinks } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, noQueryDatabase } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { Database } from '@/lib/db';
import type { CallContext, Chat, Telegram } from '@/lib/telegram';
import type { FixedClock } from '@/lib/time';

type AfterTask = Promise<unknown> | (() => unknown);

const { after, getDb, logger } = vi.hoisted(() => ({
  after: vi.fn<(task: AfterTask) => void>(),
  getDb: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
// `connection()` only works inside a Next.js request, and `after()` runs its work once the
// answer is sent: here the test runs that work itself.
vi.mock(import('next/server'), async (importOriginal) => ({
  ...(await importOriginal()),
  after,
  connection: vi.fn(),
}));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));
vi.mock(import('@/lib/log'), () => ({ logger }));

const PROCESS_FAKES = [
  'egoscope.telegram.fake',
  'egoscope.runtime-cache.process-fake',
  'egoscope.wake-plan.instance-counters',
].map((name) => Symbol.for(name));
const MINUTE = 60_000;
// Monday 30 November 2026, 10:00 UTC.
const AT = toEpochMs(Date.UTC(2026, 10, 30, 10));
const KEY_BYTES = 32;
const SECRET = Buffer.alloc(KEY_BYTES, 7).toString('base64url');
const BOT_TOKEN = `700000007:${Buffer.alloc(KEY_BYTES, 9).toString('base64url')}`;
const APP_BASE_URL = 'https://egoscope.example.test';
const HEADER = 'X-Telegram-Bot-Api-Secret-Token';
const ENDPOINT = `${APP_BASE_URL}/api/telegram/webhook`;
const CALL_BUDGET_MS = 86_400_000;
const NOT_AN_UPDATE = 'A Telegram webhook call carried a body that is not an update.';
const OWNER: Chat = { id: 700_000_101, type: 'private' };
const PRIVATE_STRANGER: Chat = { id: 700_000_202, type: 'private' };
const GROUP_STRANGER: Chat = { id: -700_000_303, type: 'group' };
const STRANGERS: readonly Chat[] = [
  PRIVATE_STRANGER,
  GROUP_STRANGER,
  { id: -700_000_404, type: 'supergroup' },
  { id: -700_000_505, type: 'channel' },
];

type Env = Readonly<Record<string, string>>;
// A Lot 2 server whose Telegram is the process's fake and whose webhook secret is set.
const FAKE_SERVER: Env = {
  EGOSCOPE_LOT: '2',
  EGOSCOPE_FAKES: 'telegram,runtime-cache',
  TELEGRAM_WEBHOOK_SECRET: SECRET,
  APP_BASE_URL,
};
// A Lot 2 server with the real Bot API adapter, which no test calls over the network.
const BOT_API_SERVER: Env = {
  EGOSCOPE_LOT: '2',
  TELEGRAM_BOT_TOKEN: BOT_TOKEN,
  TELEGRAM_WEBHOOK_SECRET: SECRET,
};

const CONFIGURED = [
  'EGOSCOPE_LOT',
  'EGOSCOPE_FAKES',
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_WEBHOOK_SECRET',
  'APP_BASE_URL',
];

/** The route as a fresh server instance with `env` loads it, over fresh process fakes. */
async function load(env: Env = FAKE_SERVER, { registered = true } = {}) {
  vi.resetModules();
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_test');
  // A server that an earlier load of the test configured leaves nothing behind.
  for (const name of CONFIGURED) {
    vi.stubEnv(name, '');
  }
  for (const [name, value] of Object.entries(env)) {
    vi.stubEnv(name, value);
  }
  for (const symbol of PROCESS_FAKES) {
    vi.stubGlobal(symbol, undefined);
  }
  const { fakeTelegram } = await import('@/lib/telegram');
  const fake = fakeTelegram();
  const ctx = { deadline: toEpochMs(AT + CALL_BUDGET_MS), signal: new AbortController().signal };
  if (registered) {
    await fake.setWebhook(ctx, { url: ENDPOINT, secretToken: SECRET });
  }
  return {
    fake,
    ctx,
    route: await import('./route'),
    notifications: await import('@/lib/notifications'),
    wakePlan: await import('@/lib/wake-plan'),
    scheduler: await import('@/lib/scheduler'),
  };
}

/** A call of the webhook with `body` and `headers`. */
const call = (body: unknown, headers: Readonly<Record<string, string>>) =>
  new Request(ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

/** A call of the webhook with the right secret token. */
const signed = (body: unknown) => call(body, { [HEADER]: SECRET });

/** Runs the work that the answers left for after them, as the host does once they are sent. */
async function runAfterAnswers(): Promise<void> {
  const work = [...after.mock.calls];
  after.mockClear();
  for (const [task] of work) {
    await (typeof task === 'function' ? task() : task);
  }
}

const attemptsOf = (kinds: readonly string[]) => ({
  ok: true,
  counters: {
    attempts: kinds.map((kind) => ({ kind, at: AT })),
    beyond: [],
    probeCalls: [],
  },
});
/** The pending link code that `startLinking` gives for the bot `bot`. */
async function startCode(
  notifications: Awaited<ReturnType<typeof load>>['notifications'],
  db: Database,
  bot: Readonly<{ bot: Telegram; ctx: CallContext }>,
): Promise<string> {
  const started = await notifications.startLinking(db, bot);
  if (!started.ok) {
    throw new Error('The test expected a code.');
  }
  return started.value.code;
}

const NOTHING_COUNTED = attemptsOf([]);

const NOTHING_LOGGED = { debug: [], info: [], warn: [], error: [] };
/** Every call that any level of the logger received since the test began. */
const logged = () => ({
  debug: logger.debug.mock.calls,
  info: logger.info.mock.calls,
  warn: logger.warn.mock.calls,
  error: logger.error.mock.calls,
});

describe('POST /api/telegram/webhook', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let clock: FixedClock;

  beforeEach(() => {
    clock = fixedClock(AT);
    onTestFinished(installFakeClock(clock));
    after.mockClear();
    getDb.mockReset();
    for (const level of Object.values(logger)) {
      level.mockClear();
    }
  });

  it('[TRV-67] [CL-TRV-25] answers 404 to every call while EGOSCOPE_LOT is 1, with the right secret or none, and compares and counts nothing', async () => {
    const stub = noQueryDatabase();
    getDb.mockResolvedValue({ ok: true, db: stub.db });
    const { fake, route, wakePlan } = await load({ ...FAKE_SERVER, EGOSCOPE_LOT: '1' });
    const body = fake.deliver(PRIVATE_STRANGER, 'hello');

    const answers = [
      await route.POST(signed(body)),
      await route.POST(call(body, {})),
      await route.POST(call(body, { [HEADER]: 'not-the-secret' })),
    ];
    await runAfterAnswers();

    expect(
      answers.map(({ status, headers }) => [status, headers.get('cache-control')]),
    ).toStrictEqual(answers.map(() => [404, 'no-store']));
    expect({
      counted: await wakePlan.drainCounters(),
      db: getDb.mock.calls.length,
      queries: stub.attempts(),
      logs: logged(),
    }).toStrictEqual({ counted: NOTHING_COUNTED, db: 0, queries: [], logs: NOTHING_LOGGED });
  });

  it('[TRV-67] [TEL-31] answers 401 to a missing, wrong or near-miss secret token, in the fake and in the Bot API adapter, and does nothing else', async () => {
    const stub = noQueryDatabase();
    getDb.mockResolvedValue({ ok: true, db: stub.db });
    const answers: Response[] = [];
    for (const env of [FAKE_SERVER, BOT_API_SERVER]) {
      const { fake, route, wakePlan } = await load(env);
      const body = fake.deliver(PRIVATE_STRANGER, 'hello');
      const nearMisses = [
        {},
        { [HEADER]: '' },
        { [HEADER]: 'not-the-secret' },
        { [HEADER]: SECRET.slice(0, -1) },
        { [HEADER]: `${SECRET}x` },
        { [HEADER]: SECRET.toUpperCase() },
        { authorization: `Bearer ${SECRET}` },
      ];
      for (const headers of nearMisses) {
        answers.push(await route.POST(call(body, headers)));
      }
      await runAfterAnswers();
      expect(await wakePlan.drainCounters()).toStrictEqual(NOTHING_COUNTED);
    }

    expect(
      answers.map(({ status, headers }) => [
        status,
        headers.get('cache-control'),
        headers.get('location'),
      ]),
    ).toStrictEqual(answers.map(() => [401, 'no-store', null]));
    expect({
      db: getDb.mock.calls.length,
      queries: stub.attempts(),
      logs: logged(),
    }).toStrictEqual({
      db: 0,
      queries: [],
      logs: NOTHING_LOGGED,
    });
  });

  it('[TRV-67] [TEL-31] answers 401 to every call while the bot is not configured, has no webhook secret or has no registered webhook, even to a header that names a secret', async () => {
    const stub = noQueryDatabase();
    getDb.mockResolvedValue({ ok: true, db: stub.db });
    const withoutToken = await load({
      EGOSCOPE_LOT: '2',
      EGOSCOPE_FAKES: 'runtime-cache',
      TELEGRAM_WEBHOOK_SECRET: SECRET,
    });
    const withoutSecret = await load({
      EGOSCOPE_LOT: '2',
      TELEGRAM_BOT_TOKEN: BOT_TOKEN,
      TELEGRAM_WEBHOOK_SECRET: '',
    });
    // The fake of this load never had a webhook registered, so it knows no secret token.
    const unregistered = await load(FAKE_SERVER, { registered: false });
    const body = { ['update_id']: 4 };

    const answers = [
      await withoutToken.route.POST(signed(body)),
      await withoutSecret.route.POST(signed(body)),
      await withoutSecret.route.POST(call(body, { [HEADER]: '' })),
      await unregistered.route.POST(signed(unregistered.fake.deliver(PRIVATE_STRANGER, 'hello'))),
    ];
    await runAfterAnswers();

    expect(answers.map(({ status }) => status)).toStrictEqual([401, 401, 401, 401]);
    expect({
      db: getDb.mock.calls.length,
      queries: stub.attempts(),
      counted: await unregistered.wakePlan.drainCounters(),
      logs: logged(),
    }).toStrictEqual({ db: 0, queries: [], counted: NOTHING_COUNTED, logs: NOTHING_LOGGED });
  });

  it('[CA-TEL-13] [CA-TRV-34] [TRV-67] [TEL-31] [CL-TRV-21] [CL-TEL-06] answers 200 to a chat that is not linked, which gets no reply and no data, opens no database, and the next database pass journals each attempt with its instant and kind of conversation', async () => {
    const stub = noQueryDatabase();
    getDb.mockResolvedValue({ ok: true, db: stub.db });
    const { fake, route, scheduler, wakePlan } = await load();

    const answers: Response[] = [];
    for (const [minute, chat] of STRANGERS.entries()) {
      clock.advance(AT + minute * MINUTE - clock.now());
      const body = fake.deliver(chat, 'hello bot');
      answers.push(await route.POST(signed(body)));
    }
    // The work after the answers runs later than the calls: each count keeps its own arrival.
    clock.advance(30 * MINUTE);
    await runAfterAnswers();

    expect(
      answers.map(({ status, headers, body }) => [status, headers.get('cache-control'), body]),
    ).toStrictEqual(answers.map(() => [200, 'no-store', null]));
    expect(STRANGERS.map(({ id }) => fake.inbox(id))).toStrictEqual(STRANGERS.map(() => []));
    expect({
      db: getDb.mock.calls.length,
      queries: stub.attempts(),
      logs: logged(),
    }).toStrictEqual({ db: 0, queries: [], logs: NOTHING_LOGGED });
    const counted = await wakePlan.drainCounters();
    expect(counted).toStrictEqual({
      ok: true,
      counters: {
        attempts: [
          { kind: 'private', at: AT },
          { kind: 'group', at: AT + MINUTE },
          { kind: 'group', at: AT + 2 * MINUTE },
          { kind: 'channel', at: AT + 3 * MINUTE },
        ],
        beyond: [],
        probeCalls: [],
      },
    });

    // The next database pass journals them: put them back in the cache that the pass reads.
    for (const [minute, chat] of STRANGERS.entries()) {
      clock.advance(AT + minute * MINUTE - clock.now());
      await route.POST(signed(fake.deliver(chat, 'hello again')));
    }
    await runAfterAnswers();
    clock.advance(AT + 40 * MINUTE - clock.now());
    const database = await createTestDatabase();
    onTestFinished(database.close);
    await scheduler.execute(database.db, []);
    const entries = await database.db
      .select({
        key: journalEntries.messageKey,
        at: journalEntries.occurredAt,
        params: journalEntries.messageParams,
      })
      .from(journalEntries)
      .orderBy(asc(journalEntries.occurredAt), asc(journalEntries.id));
    expect(
      entries
        .filter(({ key }) => key === 'telegram_update_ignored')
        .map(({ at, params }) => [at.getTime(), params]),
    ).toStrictEqual([
      [AT, { conversation: 'private' }],
      [AT + MINUTE, { conversation: 'group' }],
      [AT + 2 * MINUTE, { conversation: 'group' }],
      [AT + 3 * MINUTE, { conversation: 'channel' }],
    ]);
  });

  it('[TEL-31] [TRV-67] keeps a stranger off the database while a chat is linked, and an update of the linked chat opens it after the answer', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { fake, ctx, route, notifications, wakePlan } = await load();
    fake.deliver(OWNER, '/start');
    const code = await startCode(notifications, database.db, { bot: fake, ctx });
    const stub = noQueryDatabase();
    getDb.mockResolvedValue({ ok: true, db: stub.db });

    // A stranger's `/start` with a code that is not the pending one, and a message of a group.
    const wrongCode = fake.deliver(PRIVATE_STRANGER, '/start not-the-pending-code');
    const strangers = [wrongCode, fake.deliver(GROUP_STRANGER, 'hello')];
    for (const body of strangers) {
      await route.POST(signed(body));
      await runAfterAnswers();
      // The counter writes to the cache at most once a minute under a stream.
      clock.advance(2 * MINUTE);
    }

    expect({
      db: getDb.mock.calls.length,
      queries: stub.attempts(),
      logs: logged(),
      counted: await wakePlan.drainCounters(),
    }).toStrictEqual({
      db: 0,
      queries: [],
      logs: NOTHING_LOGGED,
      counted: {
        ok: true,
        counters: {
          attempts: [
            { kind: 'private', at: AT },
            { kind: 'group', at: AT + 2 * MINUTE },
          ],
          beyond: [],
          probeCalls: [],
        },
      },
    });

    // The pending code from a private chat needs the database, which opens after the answer.
    getDb.mockResolvedValue({ ok: true, db: database.db });
    const owner = fake.deliver(OWNER, `/start ${code}`);
    const answer = await route.POST(signed(owner));
    const openedBefore = getDb.mock.calls.length;
    await runAfterAnswers();

    expect({
      status: answer.status,
      opened: [openedBefore, getDb.mock.calls.length],
      link: await database.db
        .select({ chat: telegramLinks.chatId, status: telegramLinks.status })
        .from(telegramLinks),
      logs: logged(),
    }).toStrictEqual({
      status: 200,
      opened: [0, 1],
      link: [{ chat: OWNER.id, status: 'linked' }],
      logs: NOTHING_LOGGED,
    });
  });

  it('[TEL-31] changes nothing when Telegram delivers the same update again', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    getDb.mockResolvedValue({ ok: true, db: database.db });
    const { fake, ctx, route, notifications, wakePlan } = await load();
    fake.deliver(OWNER, '/start');
    const code = await startCode(notifications, database.db, { bot: fake, ctx });
    const body = fake.deliver(OWNER, `/start ${code}`);

    const first = await route.POST(signed(body));
    await runAfterAnswers();
    const linked = await database.db.select().from(telegramLinks);
    const messages = fake.inbox(OWNER.id).length;
    const second = await route.POST(signed(body));
    await runAfterAnswers();

    expect([first.status, second.status, messages, fake.inbox(OWNER.id).length]).toStrictEqual([
      200, 200, 1, 1,
    ]);
    expect(await database.db.select().from(telegramLinks)).toStrictEqual(linked);
    expect(await wakePlan.drainCounters()).toStrictEqual(NOTHING_COUNTED);
    expect(logged()).toStrictEqual(NOTHING_LOGGED);
  });

  it('[TEL-37] opens the database after the answer for the linked chat blocking the bot, which breaks the link', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    getDb.mockResolvedValue({ ok: true, db: database.db });
    const { fake, ctx, route, notifications } = await load();
    fake.deliver(OWNER, '/start');
    const code = await startCode(notifications, database.db, { bot: fake, ctx });
    await notifications.confirmChatLink(database.db, { bot: fake, ctx }, { chat: OWNER, code });

    const answer = await route.POST(signed(fake.block(OWNER)));
    await runAfterAnswers();

    expect(answer.status).toBe(200);
    expect(getDb).toHaveBeenCalledOnce();
    expect(
      await database.db.select({ status: telegramLinks.status }).from(telegramLinks),
    ).toStrictEqual([{ status: 'broken' }]);
    expect(logged()).toStrictEqual(NOTHING_LOGGED);
  });

  it('[TRV-67] answers 200 at once and leaves the work for after the answer, which counts the arrival instant', async () => {
    const { fake, route, wakePlan } = await load();

    const answer = await route.POST(signed(fake.deliver(PRIVATE_STRANGER, 'hello')));
    const before = await wakePlan.drainCounters();
    clock.advance(5 * MINUTE);
    await runAfterAnswers();

    expect(answer.status).toBe(200);
    expect(before).toStrictEqual(NOTHING_COUNTED);
    expect(await wakePlan.drainCounters()).toStrictEqual(attemptsOf(['private']));
    expect(logged()).toStrictEqual(NOTHING_LOGGED);
  });

  it('[TEL-31] answers 200 to an update that names no chat, and counts nothing', async () => {
    const stub = noQueryDatabase();
    getDb.mockResolvedValue({ ok: true, db: stub.db });
    const { route, wakePlan } = await load();

    const answer = await route.POST(signed({ ['update_id']: 12 }));
    await runAfterAnswers();

    expect(answer.status).toBe(200);
    expect(await wakePlan.drainCounters()).toStrictEqual(NOTHING_COUNTED);
    expect({
      db: getDb.mock.calls.length,
      queries: stub.attempts(),
      logs: logged(),
    }).toStrictEqual({ db: 0, queries: [], logs: NOTHING_LOGGED });
  });

  it('[TRV-67] [CL-TEL-06] answers 200 to a body that is no JSON or no update, counts and journals nothing, and writes one warning that holds neither the body nor a header', async () => {
    const stub = noQueryDatabase();
    getDb.mockResolvedValue({ ok: true, db: stub.db });
    const { route, wakePlan } = await load();
    const bodies = [
      '',
      'not json {',
      'null',
      '[]',
      '{"message":{"text":"/start secret-code"}}',
      '{"update_id":"7"}',
    ];

    const answers = [];
    for (const body of bodies) {
      answers.push(await route.POST(signed(body)));
    }
    await runAfterAnswers();

    expect(
      answers.map(({ status, headers }) => [status, headers.get('cache-control')]),
    ).toStrictEqual(bodies.map(() => [200, 'no-store']));
    expect(logged()).toStrictEqual({ ...NOTHING_LOGGED, warn: bodies.map(() => [NOT_AN_UPDATE]) });
    expect(await wakePlan.drainCounters()).toStrictEqual(NOTHING_COUNTED);
    expect({
      db: getDb.mock.calls.length,
      queries: stub.attempts(),
      afters: after.mock.calls.length,
    }).toStrictEqual({
      db: 0,
      queries: [],
      afters: 0,
    });
  });
});
