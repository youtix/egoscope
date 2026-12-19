import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, events, eventSources, parameterOverrides } from '@/lib/db';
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

import type { LinkCheckRun } from './link-checks';
import type { Database } from '@/lib/db';

const START = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
const SECOND_MS = 1000;
const DEFAULT_TIMEOUT_MS = 10 * SECOND_MS;
const HOUR_MS = 3_600_000;
const MORE_THAN_ONE_READ = 30;
/**
 * The reads that one call of the job may make. The reads of a call that never ends cannot be
 * waited out by a timer, since they only ever yield to the microtask queue: the call fails at
 * this count, far above what any test needs, instead of running without end.
 */
const READS_BOUND = 1000;
/** An address that redirects of a source lead to, and that is itself no source. */
const MOVED = 'https://news.test/moved';
/** A second address that a redirect leads to, which answers that the page is gone for good. */
const GONE = 'https://news.test/gone';

/** The module under test and the link-check port, over the shared fake of the link check. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'link-check');
  return {
    checks: await import('./link-checks'),
    port: await import('@/lib/link-check'),
  };
}

/** The link of the `n`th source of a test. */
const linkOf = (n: number) => `https://news.test/article-${String(n)}`;

/** A budget of `lastsMs` from the instant the clock starts at, with a signal that nobody aborts. */
function budget(lastsMs: number): LinkCheckRun {
  return { endsAt: toEpochMs(START + lastsMs), signal: new AbortController().signal };
}

describe('link checks', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;
  let eventId: number;
  let loaded: Awaited<ReturnType<typeof load>>;
  let clock: ReturnType<typeof fixedClock>;
  let calls: string[];

  /**
   * Notes the address of every probe in `calls`, and runs `afterProbe` with the number of probes
   * made once each one has answered, as the time of a real request would pass.
   */
  function watchProbes(afterProbe: (made: number) => void | Promise<void> = () => undefined): void {
    const fake = loaded.port.fakeLinkCheck();
    const probe = fake.probe.bind(fake);
    const spy = vi.spyOn(fake, 'probe').mockImplementation(async (ctx, request) => {
      calls.push(request.url);
      const outcome = await probe(ctx, request);
      await afterProbe(calls.length);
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

  /** Runs one call of the job, and fails the test when the call makes more reads than the bound. */
  async function runCall(run: LinkCheckRun): ReturnType<typeof loaded.checks.processLinkChecks> {
    let reads = 0;
    const bounded = new Proxy(db, {
      get(target, property, receiver) {
        if (property === 'select') {
          reads += 1;
          if (reads > READS_BOUND) {
            throw new Error(
              `The call made more than ${String(READS_BOUND)} reads and never ended.`,
            );
          }
        }
        const value: unknown = Reflect.get(target, property, receiver);
        return value;
      },
    });
    return loaded.checks.processLinkChecks(bounded, run);
  }

  async function storedSources() {
    return db
      .select({
        url: eventSources.url,
        linkStatus: eventSources.linkStatus,
        linkCheckedAt: eventSources.linkCheckedAt,
      })
      .from(eventSources)
      .orderBy(asc(eventSources.id));
  }

  async function checkedAts() {
    const sources = await storedSources();
    return sources.map(({ linkCheckedAt }) => linkCheckedAt);
  }

  async function switchOff(): Promise<void> {
    await db
      .insert(parameterOverrides)
      .values({ parameterKey: 'imports.linkCheckEnabled', value: false });
  }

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
    ({ id: playerId } = await insertPlayer(db));
    const imported = await insertImport(db, { request: await insertRequest(db, { playerId }) });
    ({ id: eventId } = await insertHistoricalEvent(db, { playerId, originImportId: imported.id }));
  }, DATABASE_TEST_TIMEOUT_MS);

  describe('processLinkChecks', () => {
    it('[IMP-17] [CL-IMP-25] marks a 404, a 410 and an unresolvable host not found, and nothing else', async () => {
      const fake = loaded.port.fakeLinkCheck();
      const answers = [
        { status: 404 },
        { status: 410 },
        'unresolved',
        { status: 200 },
        { status: 401 },
        { status: 403 },
        { status: 429 },
        { status: 500 },
        { status: 503 },
        'timeout',
        { redirectTo: MOVED },
        { redirectTo: GONE },
      ] as const;
      await addSources(...answers.map((_, index) => index + 1));
      for (const [index, scripted] of answers.entries()) {
        fake.answer(linkOf(index + 1), scripted);
      }
      fake.answer(MOVED, { status: 404 });
      fake.answer(GONE, { status: 410 });

      const outcome = await runCall(budget(HOUR_MS));

      expect(outcome).toStrictEqual({ kind: 'done', checked: 12, notFound: 5 });
      expect(await storedSources()).toStrictEqual(
        [
          'not_found',
          'not_found',
          'not_found',
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          'not_found',
          'not_found',
        ].map((linkStatus, index) => ({
          url: linkOf(index + 1),
          linkStatus,
          linkCheckedAt: new Date(START),
        })),
      );
    });

    it('[IMP-17] [CL-IMP-25] checks each link once and never retries it, a mark or none', async () => {
      loaded.port.fakeLinkCheck().answer(linkOf(1), { status: 404 });
      loaded.port.fakeLinkCheck().answer(linkOf(2), { status: 503 });
      await addSources(1, 2);
      watchProbes();

      await runCall(budget(HOUR_MS));
      clock.advance(HOUR_MS);
      const again = await runCall(budget(HOUR_MS));

      expect(calls).toStrictEqual([linkOf(1), linkOf(2)]);
      expect(again).toStrictEqual({ kind: 'done', checked: 0, notFound: 0 });
      expect(await checkedAts()).toStrictEqual([new Date(START), new Date(START)]);
    });

    it('[IMP-17] [CL-IMP-25] deletes and blocks nothing, even for a page found missing', async () => {
      loaded.port.fakeLinkCheck().answer(linkOf(1), { status: 410 });
      await addSources(1);

      await runCall(budget(HOUR_MS));

      expect(await storedSources()).toHaveLength(1);
      const remaining = await db.select({ id: events.id }).from(events);
      expect(remaining).toStrictEqual([{ id: eventId }]);
    });

    it('[IMP-17] makes no call and stores nothing while the check is off', async () => {
      await addSources(1);
      await switchOff();
      watchProbes();

      const outcome = await runCall(budget(HOUR_MS));

      expect(outcome).toStrictEqual({ kind: 'done', checked: 0, notFound: 0 });
      expect(calls).toStrictEqual([]);
      expect(await storedSources()).toMatchObject([{ linkCheckedAt: null }]);
    });

    it('[IMP-17] [CL-IMP-25] opens each link with the timeout parameter and the run, no other source of time', async () => {
      await addSources(1);
      await db
        .insert(parameterOverrides)
        .values({ parameterKey: 'imports.linkCheckTimeoutSeconds', value: 3 });
      const probe = vi.spyOn(loaded.port.fakeLinkCheck(), 'probe');
      onTestFinished(() => {
        probe.mockRestore();
      });
      const run = budget(HOUR_MS);

      await runCall(run);

      expect(probe).toHaveBeenCalledExactlyOnceWith(
        { deadline: run.endsAt, signal: run.signal },
        { url: linkOf(1), timeoutMs: 3 * SECOND_MS },
      );
    });

    it('[IMP-17] [TRV-30] opens the oldest sources first and keeps its chunk inside the budget, then resumes from the rest', async () => {
      await addSources(3, 1, 2, 5, 4);
      watchProbes(() => {
        clock.advance(DEFAULT_TIMEOUT_MS);
      });

      // Probes start at 0 s and 10 s: at 20 s the budget of 20 s leaves no room for a 10 s timeout.
      const first = await runCall(budget(2 * DEFAULT_TIMEOUT_MS));
      expect(first).toStrictEqual({ kind: 'more', checked: 2, notFound: 0 });
      expect(calls).toStrictEqual([linkOf(3), linkOf(1)]);

      const second = await runCall(budget(10 * DEFAULT_TIMEOUT_MS));
      expect(second).toStrictEqual({ kind: 'done', checked: 3, notFound: 0 });
      expect(calls).toStrictEqual([linkOf(3), linkOf(1), linkOf(2), linkOf(5), linkOf(4)]);
    });

    it('[IMP-17] [TRV-30] starts no probe that the budget cannot finish, a budget just short of its timeout included', async () => {
      await addSources(1);
      watchProbes();

      const short = await runCall(budget(DEFAULT_TIMEOUT_MS - 1));
      expect(short).toStrictEqual({ kind: 'more', checked: 0, notFound: 0 });
      expect(calls).toStrictEqual([]);

      const exact = await runCall(budget(DEFAULT_TIMEOUT_MS));
      expect(exact).toStrictEqual({ kind: 'done', checked: 1, notFound: 0 });
      expect(calls).toStrictEqual([linkOf(1)]);
    });

    it('[IMP-17] reads further sources until none is left, past one read', async () => {
      const numbers = Array.from({ length: MORE_THAN_ONE_READ }, (_, index) => index + 1);
      await addSources(...numbers);
      watchProbes();

      const outcome = await runCall(budget(HOUR_MS));

      expect(outcome).toStrictEqual({ kind: 'done', checked: MORE_THAN_ONE_READ, notFound: 0 });
      expect(calls).toStrictEqual(numbers.map((n) => linkOf(n)));
    });

    it('[IMP-17] [CL-IMP-25] leaves the source unchecked when its signal stops a probe, and stops the chunk', async () => {
      await addSources(1, 2, 3);
      const controller = new AbortController();
      watchProbes((made) => {
        if (made === 1) {
          controller.abort();
        }
      });

      const outcome = await runCall({
        endsAt: toEpochMs(START + HOUR_MS),
        signal: controller.signal,
      });

      expect(outcome).toStrictEqual({ kind: 'more', checked: 1, notFound: 0 });
      expect(calls).toStrictEqual([linkOf(1), linkOf(2)]);
      expect(await checkedAts()).toStrictEqual([new Date(START), null, null]);
    });

    it('[IMP-17] does not count a source that disappeared while its link was open', async () => {
      loaded.port.fakeLinkCheck().answer(linkOf(1), { status: 404 });
      await addSources(1, 2);
      watchProbes(async (made) => {
        if (made === 1) {
          await db.delete(eventSources).where(eq(eventSources.url, linkOf(1)));
        }
      });

      const outcome = await runCall(budget(HOUR_MS));

      expect(outcome).toStrictEqual({ kind: 'done', checked: 1, notFound: 0 });
    });
  });

  describe('nextDueAt', () => {
    const AT = toEpochMs(START + HOUR_MS);

    it('[IMP-17] gives the asked instant while the check is on and a source is unchecked', async () => {
      await addSources(1);

      expect(await loaded.checks.nextDueAt(db, AT)).toBe(AT);
    });

    it('[IMP-17] gives nothing when every source is checked, or none exists', async () => {
      expect(await loaded.checks.nextDueAt(db, AT)).toBeNull();

      await addSources(1);
      await runCall(budget(HOUR_MS));

      expect(await loaded.checks.nextDueAt(db, AT)).toBeNull();
    });

    it('[IMP-17] gives nothing while the check is off, an unchecked source or not', async () => {
      await addSources(1);
      await switchOff();

      expect(await loaded.checks.nextDueAt(db, AT)).toBeNull();
    });
  });
});
