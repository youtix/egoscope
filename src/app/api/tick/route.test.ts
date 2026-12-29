import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, journalEntries, serveTestDatabase } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, noQueryDatabase } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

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

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const INSTANCE_COUNTERS = Symbol.for('egoscope.wake-plan.instance-counters');
const MINUTE = 60_000;
// Monday 30 November 2026, 10:00 UTC.
const AT = toEpochMs(Date.UTC(2026, 10, 30, 10));
const KEY_BYTES = 32;
const SECRET = Buffer.alloc(KEY_BYTES, 7).toString('base64url');
const BEARER = `Bearer ${SECRET}`;
const NOT_A_DUPLICATE = 'The tick records are unknown: the tick goes on as not a duplicate.';
const NOT_CONFIGURED = 'The tick needs a database pass, but the database is not configured.';

// The configuration of a server that has the secret.
const WITH_SECRET: Readonly<Record<string, string>> = { CRON_SECRET: SECRET };

/** The tick route as a fresh server instance with `env` loads it, over the process's fake cache. */
async function load(env = WITH_SECRET) {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_test');
  for (const [name, value] of Object.entries(env)) {
    vi.stubEnv(name, value);
  }
  vi.stubGlobal(PROCESS_FAKE, undefined);
  vi.stubGlobal(INSTANCE_COUNTERS, undefined);
  const { processFakeRuntimeCache } = await import('@/lib/runtime-cache');
  return {
    fake: processFakeRuntimeCache(),
    route: await import('./route'),
    scheduler: await import('@/lib/scheduler'),
    wakePlan: await import('@/lib/wake-plan'),
  };
}

/** A call of the tick with `headers`. */
const request = (headers: Readonly<Record<string, string>>, method = 'POST') =>
  new Request('https://egoscope.test/api/tick', { method, headers });

/** Lets every promise already started settle, as a host that has not yet sent the answer would. */
const settle = async (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

/** Runs the work that the answers left for after them, as the host does once they are sent. */
async function runAfterAnswers(): Promise<void> {
  const work = [...after.mock.calls];
  after.mockClear();
  for (const [task] of work) {
    await (typeof task === 'function' ? task() : task);
  }
}

describe('/api/tick', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let clock: FixedClock;

  beforeEach(() => {
    clock = fixedClock(AT);
    onTestFinished(installFakeClock(clock));
  });

  const moveTo = (minutes: number) => clock.advance(AT + minutes * MINUTE - clock.now());

  it('[TRV-65] [CA-TRV-21] refuses a tick without the bearer secret, with a wrong one or with the bare secret, with 401 and nothing run, and the next pass journals each refusal with its instant', async () => {
    const stub = noQueryDatabase();
    getDb.mockResolvedValue({ ok: true, db: stub.db });
    const { fake, route, scheduler, wakePlan } = await load();

    const answers = [await route.POST(request({}))];
    moveTo(2);
    answers.push(await route.GET(request({ authorization: 'Bearer not-the-secret' }, 'GET')));
    moveTo(4);
    answers.push(await route.POST(request({ authorization: SECRET })));
    await runAfterAnswers();

    expect(
      answers.map(({ status, headers }) => [
        status,
        headers.get('www-authenticate'),
        headers.get('cache-control'),
      ]),
    ).toStrictEqual([
      [401, 'Bearer', 'no-store'],
      [401, 'Bearer', 'no-store'],
      [401, 'Bearer', 'no-store'],
    ]);
    expect({
      ticks: fake.writeCount('tick:last'),
      plans: fake.writeCount(wakePlan.PLAN_KEY),
      db: getDb.mock.calls.length,
      queries: stub.attempts(),
    }).toStrictEqual({ ticks: 0, plans: 0, db: 0, queries: [] });

    const database = await createTestDatabase();
    onTestFinished(database.close);
    await scheduler.execute(database.db, []);
    const refusals = await database.db
      .select({ occurredAt: journalEntries.occurredAt })
      .from(journalEntries)
      .where(eq(journalEntries.messageKey, 'trigger_refused'))
      .orderBy(asc(journalEntries.occurredAt));
    expect(refusals.map(({ occurredAt }) => occurredAt.getTime())).toStrictEqual([
      AT,
      AT + 2 * MINUTE,
      AT + 4 * MINUTE,
    ]);
  });

  it('[TRV-65] [CA-TRV-21] refuses a header that misses the secret narrowly: another scheme, the secret one character short, one character off or one character long, or two spaces after the scheme, with 401, no query, and each refusal counted', async () => {
    const stub = noQueryDatabase();
    getDb.mockResolvedValue({ ok: true, db: stub.db });
    const { fake, route, wakePlan } = await load();
    // The secret ends with `c`: the header that is one character off ends with `d`.
    const nearMisses = [
      `Basic ${SECRET}`,
      `Bearer ${SECRET.slice(0, -1)}`,
      `Bearer ${SECRET.slice(0, -1)}d`,
      `${BEARER}c`,
      `Bearer  ${SECRET}`,
    ];

    const answers: Response[] = [];
    for (const [minute, authorization] of nearMisses.entries()) {
      moveTo(minute);
      answers.push(await route.POST(request({ authorization })));
    }
    await runAfterAnswers();

    expect(
      answers.map(({ status, headers }) => [status, headers.get('www-authenticate')]),
    ).toStrictEqual(nearMisses.map(() => [401, 'Bearer']));
    expect({
      ticks: fake.writeCount('tick:last'),
      db: getDb.mock.calls.length,
      queries: stub.attempts(),
      counted: await wakePlan.drainCounters(),
    }).toStrictEqual({
      ticks: 0,
      db: 0,
      queries: [],
      counted: {
        ok: true,
        counters: {
          attempts: nearMisses.map((_, minute) => ({
            kind: 'refused_trigger',
            at: AT + minute * MINUTE,
          })),
          beyond: [],
          probeCalls: [],
        },
      },
    });
  });

  it('[TRV-65] refuses every call while the server has no secret, and counts each refusal, or while its configuration is invalid', async () => {
    const withoutSecret = await load({});
    const refused = [await withoutSecret.route.POST(request({ authorization: 'Bearer ' }))];
    await runAfterAnswers();
    const counted = await withoutSecret.wakePlan.drainCounters();
    // An invalid configuration leaves Vercel's cache to count in, after the answer.
    const invalid = await load({ CRON_SECRET: SECRET, LOG_LEVEL: 'INFO' });
    refused.push(await invalid.route.POST(request({ authorization: BEARER })));

    expect(refused.map(({ status }) => status)).toStrictEqual([401, 401]);
    expect(counted).toStrictEqual({
      ok: true,
      counters: { attempts: [{ kind: 'refused_trigger', at: AT }], beyond: [], probeCalls: [] },
    });
    expect({ counting: after.mock.calls.length, db: getDb.mock.calls.length }).toStrictEqual({
      counting: 1,
      db: 0,
    });
  });

  it('[TRV-25] answers 202 at once to the bearer secret, then records the tick and its caller and opens the database only for a pass', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    // The pass runs the weekly backup of that Monday, which reads through the direct connection.
    onTestFinished(serveTestDatabase(database));
    getDb.mockResolvedValue({ ok: true, db: database.db });
    const { route, wakePlan } = await load();

    // The Worker names itself, whatever its user agent says.
    const first = await route.POST(
      request({
        authorization: BEARER,
        'x-tick-source': 'cloudflare',
        'user-agent': 'Cloudflare-Workers',
      }),
    );
    // Nothing of the tick starts before the host runs the work left for after the answer.
    await settle();
    expect({
      status: first.status,
      cache: first.headers.get('cache-control'),
      ticks: await wakePlan.lastTicks(),
      db: getDb.mock.calls.length,
    }).toStrictEqual({ status: 202, cache: 'no-store', ticks: { ok: true, ticks: null }, db: 0 });
    await runAfterAnswers();
    moveTo(5);
    const vercel = { authorization: BEARER, 'user-agent': 'vercel-cron/1.0' };
    const second = await route.GET(request(vercel, 'GET'));
    await runAfterAnswers();
    moveTo(10);
    const third = await route.POST(request({ authorization: BEARER }));
    await runAfterAnswers();

    expect([second.status, third.status]).toStrictEqual([202, 202]);
    expect(await wakePlan.lastTicks()).toStrictEqual({
      ok: true,
      ticks: {
        lastAcceptedAt: AT + 10 * MINUTE,
        callers: {
          cloudflare: AT,
          'vercel-cron/1.0': AT + 5 * MINUTE,
          unnamed: AT + 10 * MINUTE,
        },
      },
    });
    // The first tick found no plan and ran a pass; the next two found nothing due.
    expect(getDb).toHaveBeenCalledOnce();
  });

  it('[TRV-25] keeps an idle tick off the database: no connection and no query', async () => {
    const stub = noQueryDatabase();
    getDb.mockResolvedValue({ ok: true, db: stub.db });
    const { route, wakePlan } = await load();
    await wakePlan.writePlan({
      computedAt: toEpochMs(AT - 10 * MINUTE),
      entries: [{ task: 'purge', dueAt: toEpochMs(AT + 60 * MINUTE) }],
      probes: [],
    });

    const answer = await route.POST(request({ authorization: BEARER }));
    await runAfterAnswers();

    expect({
      status: answer.status,
      db: getDb.mock.calls.length,
      queries: stub.attempts(),
    }).toStrictEqual({ status: 202, db: 0, queries: [] });
  });

  it('[TRV-25] ignores a tick within a minute of the last accepted one, the second caller or a run delivered twice', async () => {
    getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });
    const { route, wakePlan } = await load();
    // Nothing is due at the first tick; the purge is due ten seconds after it.
    await wakePlan.writePlan({
      computedAt: toEpochMs(AT - 10 * MINUTE),
      entries: [{ task: 'purge', dueAt: toEpochMs(AT + MINUTE / 6) }],
      probes: [],
    });

    await route.POST(request({ authorization: BEARER, 'x-tick-source': 'cloudflare' }));
    await runAfterAnswers();
    clock.advance(MINUTE - 1);
    const duplicate = await route.POST(
      request({ authorization: BEARER, 'user-agent': 'vercel-cron/1.0' }),
    );
    await runAfterAnswers();
    expect({ status: duplicate.status, db: getDb.mock.calls.length }).toStrictEqual({
      status: 202,
      db: 0,
    });

    clock.advance(1);
    await route.POST(request({ authorization: BEARER, 'user-agent': 'vercel-cron/1.0' }));
    await runAfterAnswers();
    expect(await wakePlan.lastTicks()).toStrictEqual({
      ok: true,
      ticks: {
        lastAcceptedAt: AT + MINUTE,
        callers: { cloudflare: AT, 'vercel-cron/1.0': AT + MINUTE },
      },
    });
    expect(getDb).toHaveBeenCalledOnce();
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(NOT_CONFIGURED, { reason: 'due' });
  });

  it('[TRV-25] [TRV-31] goes on as not a duplicate while the cache fails, still answering 202, and opens the database at most once an hour', async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    // The pass runs the weekly backup of that Monday, which reads through the direct connection.
    onTestFinished(serveTestDatabase(database));
    getDb.mockResolvedValue({ ok: true, db: database.db });
    const { fake, route } = await load();
    fake.setAvailable(false);

    const answers = [await route.POST(request({ authorization: BEARER }))];
    await runAfterAnswers();
    moveTo(5);
    answers.push(await route.POST(request({ authorization: BEARER })));
    await runAfterAnswers();

    expect(answers.map(({ status }) => status)).toStrictEqual([202, 202]);
    expect(getDb).toHaveBeenCalledOnce();
    expect(logger.warn.mock.calls.filter(([message]) => message === NOT_A_DUPLICATE)).toStrictEqual(
      [
        [NOT_A_DUPLICATE, { cache: 'unavailable' }],
        [NOT_A_DUPLICATE, { cache: 'unavailable' }],
      ],
    );
  });
});
