import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  eventSources,
  journalEntries,
  parameterOverrides,
  taskRuns,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventSource,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { Database } from '@/lib/db';
import type { TaskContext } from '@/lib/scheduler';

const START = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
const SECOND_MS = 1000;
const DEFAULT_TIMEOUT_MS = 10 * SECOND_MS;
const HOUR_MS = 3_600_000;
const PASS = '00000000-0000-4000-8000-000000000004';

/** The handler under test and the link-check port, over the shared fake of the link check. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'link-check');
  return {
    task: await import('./link-check'),
    port: await import('@/lib/link-check'),
  };
}

/** The link of the `n`th source of a test. */
const linkOf = (n: number) => `https://news.test/article-${String(n)}`;

describe('the link check task', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let eventId: number;
  let runId: number;
  let clock: ReturnType<typeof fixedClock>;
  let loaded: Awaited<ReturnType<typeof load>>;
  let calls: string[];

  /**
   * Notes the address of every probe in `calls`, and runs `afterProbe` once each one has
   * answered, as the time of a real request would pass.
   */
  function watchProbes(afterProbe: () => void = () => undefined): void {
    const fake = loaded.port.fakeLinkCheck();
    const probe = fake.probe.bind(fake);
    const spy = vi.spyOn(fake, 'probe').mockImplementation(async (ctx, request) => {
      calls.push(request.url);
      const outcome = await probe(ctx, request);
      afterProbe();
      return outcome;
    });
    onTestFinished(() => {
      spy.mockRestore();
    });
  }

  /** Adds the sources `numbers` to the event, in that order, each link never checked. */
  async function addSources(...numbers: readonly number[]): Promise<void> {
    for (const n of numbers) {
      await insertEventSource(db, {
        playerEventId: eventId,
        overrides: { position: n, url: linkOf(n), cleanedUrl: linkOf(n) },
      });
    }
  }

  /** The context of a chunk that starts at the clock's instant and may last `lastsMs`. */
  const contextOf = (cursor: string | null, lastsMs: number): TaskContext => ({
    db,
    now: toEpochMs(START),
    budget: { endsAt: toEpochMs(START + lastsMs) },
    passId: PASS,
    cursor,
    trigger: 'scheduled',
    runId,
  });

  const journaled = async () =>
    db
      .select({ taskRunId: journalEntries.taskRunId, params: journalEntries.messageParams })
      .from(journalEntries)
      .where(eq(journalEntries.messageKey, 'links_checked'));

  const checkedCount = async () => {
    const sources = await db.select({ at: eventSources.linkCheckedAt }).from(eventSources);
    return sources.filter(({ at }) => at !== null).length;
  };

  beforeEach(async () => {
    clock = fixedClock(START);
    onTestFinished(installFakeClock(clock));
    loaded = await load();
    loaded.port.fakeLinkCheck().reset();
    onTestFinished(() => {
      loaded.port.fakeLinkCheck().reset();
    });
    calls = [];
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await insertEventType(db);
    const { id: playerId } = await insertPlayer(db);
    const imported = await insertImport(db, { request: await insertRequest(db, { playerId }) });
    ({ id: eventId } = await insertHistoricalEvent(db, { playerId, originImportId: imported.id }));
    const [run] = await db
      .insert(taskRuns)
      .values({
        taskKey: 'link-check',
        trigger: 'scheduled',
        dueAt: new Date(START),
        startedAt: new Date(START),
        passId: PASS,
      })
      .returning({ id: taskRuns.id });
    runId = run?.id ?? 0;
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The time that a probe takes: the clock moves on by its whole timeout. */
  const advanceClock = (): void => {
    clock.advance(DEFAULT_TIMEOUT_MS);
  };

  it('[IMP-17] [TRV-41] checks the links of a run in one chunk and journals the run once with its counts', async () => {
    loaded.port.fakeLinkCheck().answer(linkOf(2), { status: 404 });
    await addSources(1, 2, 3);

    const outcome = await loaded.task.runLinkCheck(contextOf(null, HOUR_MS));

    expect(outcome).toStrictEqual({ kind: 'done', result: 'succeeded' });
    expect(await journaled()).toStrictEqual([
      { taskRunId: runId, params: { checkedCount: 3, notFoundCount: 1 } },
    ]);
    expect(await checkedCount()).toBe(3);
  });

  it('[IMP-17] [TRV-30] [TRV-41] carries the counts of a run in its cursor over two chunks and journals them once, at the last', async () => {
    const fake = loaded.port.fakeLinkCheck();
    fake.answer(linkOf(2), { status: 404 });
    fake.answer(linkOf(4), { status: 410 });
    await addSources(1, 2, 3, 4, 5);
    watchProbes(advanceClock);

    // Probes start at 0 s and 10 s: at 20 s the budget of 20 s leaves no room for a 10 s timeout.
    const first = await loaded.task.runLinkCheck(contextOf(null, 2 * DEFAULT_TIMEOUT_MS));
    expect(first).toStrictEqual({ kind: 'more', cursor: '{"checked":2,"notFound":1}' });
    expect(await journaled()).toStrictEqual([]);
    expect(calls).toStrictEqual([linkOf(1), linkOf(2)]);

    const second = await loaded.task.runLinkCheck(contextOf('{"checked":2,"notFound":1}', HOUR_MS));
    expect({ second, calls, entries: await journaled() }).toStrictEqual({
      second: { kind: 'done', result: 'succeeded' },
      calls: [linkOf(1), linkOf(2), linkOf(3), linkOf(4), linkOf(5)],
      entries: [{ taskRunId: runId, params: { checkedCount: 5, notFoundCount: 2 } }],
    });
  });

  it('[IMP-17] [TRV-30] gives a chunk that checked nothing for want of budget the counts it was given', async () => {
    await addSources(1);
    watchProbes();

    const outcome = await loaded.task.runLinkCheck(
      contextOf('{"checked":4,"notFound":3}', DEFAULT_TIMEOUT_MS - 1),
    );

    expect(outcome).toStrictEqual({ kind: 'more', cursor: '{"checked":4,"notFound":3}' });
    expect(calls).toStrictEqual([]);
    expect(await journaled()).toStrictEqual([]);
  });

  it('[IMP-17] [TRV-41] journals nothing for a run that checked nothing, the check being off', async () => {
    await addSources(1);
    await db
      .insert(parameterOverrides)
      .values({ parameterKey: 'imports.linkCheckEnabled', value: false });
    watchProbes();

    const outcome = await loaded.task.runLinkCheck(contextOf(null, HOUR_MS));

    expect(outcome).toStrictEqual({ kind: 'done', result: 'succeeded' });
    expect(calls).toStrictEqual([]);
    expect(await journaled()).toStrictEqual([]);
  });

  it('[IMP-17] [TRV-41] journals nothing for a run that checked nothing, no source being left to check', async () => {
    watchProbes();

    const outcome = await loaded.task.runLinkCheck(contextOf(null, HOUR_MS));

    expect(outcome).toStrictEqual({ kind: 'done', result: 'succeeded' });
    expect(calls).toStrictEqual([]);
    expect(await journaled()).toStrictEqual([]);
  });

  it('[IMP-17] [TRV-41] journals a run that checked one source and found none missing', async () => {
    await addSources(1);

    const outcome = await loaded.task.runLinkCheck(contextOf(null, HOUR_MS));

    expect(outcome).toStrictEqual({ kind: 'done', result: 'succeeded' });
    expect(await journaled()).toStrictEqual([
      { taskRunId: runId, params: { checkedCount: 1, notFoundCount: 0 } },
    ]);
  });

  it.each([
    ['a negative count', '{"checked":-1,"notFound":0}', 'too_small'],
    ['a missing count', '{"checked":1}', 'invalid_type'],
    ['a count that is no integer', '{"checked":1.5,"notFound":0}', 'invalid_type'],
    ['a key of another run', '{"checked":1,"notFound":0,"step":2}', 'unrecognized_keys'],
  ])(
    '[TRV-30] fails on a cursor it did not write, %s, probing and journaling nothing',
    async (_, cursor, code) => {
      await addSources(1);
      watchProbes();

      await expect(loaded.task.runLinkCheck(contextOf(cursor, HOUR_MS))).rejects.toThrow(code);

      expect(calls).toStrictEqual([]);
      expect(await journaled()).toStrictEqual([]);
      expect(await checkedCount()).toBe(0);
    },
  );
});
