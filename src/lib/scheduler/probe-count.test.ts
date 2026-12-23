import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase, taskRuns } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import { callsByRun, countProbeCalls } from './probe-count';

import type { CountedRun } from './probe-count';
import type { Database } from '@/lib/db';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// Wednesday 25 November 2026, 14:00 UTC, the start of the day's statistics update.
const START = Date.UTC(2026, 10, 25, 14);
const at = (offset: number) => toEpochMs(START + offset);
const PASS = '00000000-0000-4000-8000-000000000003';
// The largest value of the `smallint` column of the count.
const SMALLINT_MAX = 32_767;

const stats = (...offsets: number[]) =>
  offsets.map((offset) => ({ service: 'statsSource' as const, at: at(offset) }));
const telegram = (...offsets: number[]) =>
  offsets.map((offset) => ({ service: 'telegram' as const, at: at(offset) }));

describe('the assignment of probe calls to runs', () => {
  const running: CountedRun = { id: 1, startedAt: at(0), finishedAt: null };
  const finished: CountedRun = { id: 2, startedAt: at(0), finishedAt: at(HOUR) };

  it('[CL-TRV-23] gives a running run the calls at and after its start, and not the one before', () => {
    expect(callsByRun([running], [at(-1), at(0), at(1), at(DAY)])).toStrictEqual(new Map([[1, 3]]));
  });

  it('[CL-TRV-23] gives a finished run the calls at and before its end, and not the one after', () => {
    expect(callsByRun([finished], [at(0), at(HOUR), at(HOUR + 1)])).toStrictEqual(
      new Map([[2, 2]]),
    );
  });

  it('[CL-TRV-23] gives a call at the instant that one run ended and the next started to the next', () => {
    const earlier: CountedRun = { id: 3, startedAt: at(-DAY), finishedAt: at(0) };
    const later: CountedRun = { id: 4, startedAt: at(0), finishedAt: null };
    expect(callsByRun([later, earlier], [at(-1), at(0), at(1)])).toStrictEqual(
      new Map([
        [3, 1],
        [4, 2],
      ]),
    );
  });

  it('[CL-TRV-23] gives a call to the latest run that started, and to no run once that one has ended', () => {
    const first: CountedRun = { id: 5, startedAt: at(-DAY), finishedAt: null };
    const second: CountedRun = { id: 6, startedAt: at(0), finishedAt: at(HOUR) };
    expect(callsByRun([second, first], [at(HOUR + 1)])).toStrictEqual(new Map());
  });

  it('[CL-TRV-23] gives nothing when there is no run or no call', () => {
    expect(callsByRun([], [at(0)])).toStrictEqual(new Map());
    expect(callsByRun([running], [])).toStrictEqual(new Map());
  });
});

describe(
  'the count of the probes of a statistics update',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;

    beforeEach(async () => {
      const database = await createTestDatabase();
      db = database.db;
      return database.close;
    }, DATABASE_TEST_TIMEOUT_MS);

    /** Inserts a scheduled run of the statistics update of the 25th, waiting unless `fields` end it. */
    async function insertRun(fields: Partial<typeof taskRuns.$inferInsert> = {}) {
      const [row] = await db
        .insert(taskRuns)
        .values({
          taskKey: 'statistics-update',
          trigger: 'scheduled',
          dueAt: new Date(at(0)),
          startedAt: new Date(at(0)),
          passId: PASS,
          ...fields,
        })
        .returning();
      if (row === undefined) {
        throw new Error('The run was not inserted.');
      }
      return row;
    }

    const count = async (calls: Parameters<typeof countProbeCalls>[1]) => {
      await db.transaction(async (tx) => {
        await countProbeCalls(tx, calls);
      });
    };

    const countOf = async (id: number) => {
      const [row] = await db
        .select({ probeCount: taskRuns.probeCount })
        .from(taskRuns)
        .where(eq(taskRuns.id, id));
      return row?.probeCount;
    };

    it('[CL-TRV-23] adds the calls of the stats source to a waiting run, drain after drain', async () => {
      const run = await insertRun();
      await count(stats(MINUTE, 2 * MINUTE, 3 * MINUTE));
      expect(await countOf(run.id)).toBe(3);
      await count(stats(4 * MINUTE, 5 * MINUTE));
      expect(await countOf(run.id)).toBe(5);
    });

    it('[CL-TRV-23] counts the calls of the stats source alone, and leaves null a run that only telegram calls reach', async () => {
      const run = await insertRun();
      await count(telegram(MINUTE, 2 * MINUTE));
      expect(await countOf(run.id)).toBeNull();
      await count([...telegram(3 * MINUTE), ...stats(MINUTE, 2 * MINUTE), ...telegram(4 * MINUTE)]);
      expect(await countOf(run.id)).toBe(2);
    });

    it('[CL-TRV-23] counts the calls at the start and at the end of a run, and not those a millisecond outside', async () => {
      const run = await insertRun({
        finishedAt: new Date(at(HOUR)),
        result: 'succeeded',
      });
      await count(stats(-1, 0, HOUR, HOUR + 1));
      expect(await countOf(run.id)).toBe(2);
    });

    it('[CL-TRV-23] [CL-TRV-25] counts a late call within the window of a run that ended earlier', async () => {
      const run = await insertRun({ finishedAt: new Date(at(HOUR)), result: 'succeeded' });
      await insertRun({
        dueAt: new Date(at(DAY)),
        startedAt: new Date(at(DAY)),
      });
      await count(stats(HOUR - MINUTE));
      expect(await countOf(run.id)).toBe(1);
    });

    it('[CL-TRV-23] [CL-TRV-25] gives the calls of two days in one drain to the run of their own day', async () => {
      const earlier = await insertRun({ finishedAt: new Date(at(HOUR)), result: 'succeeded' });
      const later = await insertRun({
        dueAt: new Date(at(DAY)),
        startedAt: new Date(at(DAY)),
      });
      await count(stats(HOUR - 2 * MINUTE, HOUR - MINUTE, DAY, DAY + MINUTE, DAY + 2 * MINUTE));
      expect(await countOf(earlier.id)).toBe(2);
      expect(await countOf(later.id)).toBe(3);
    });

    it('[CL-TRV-23] gives a call at the instant that one run ended and the next started to the next run', async () => {
      const earlier = await insertRun({ finishedAt: new Date(at(HOUR)), result: 'succeeded' });
      const later = await insertRun({
        dueAt: new Date(at(HOUR)),
        startedAt: new Date(at(HOUR)),
      });
      await count(stats(HOUR));
      expect(await countOf(earlier.id)).toBeNull();
      expect(await countOf(later.id)).toBe(1);
    });

    it('[CL-TRV-23] leaves null the manual run of the statistics update that covers the calls', async () => {
      const run = await insertRun({
        trigger: 'on_demand',
        finishedAt: new Date(at(HOUR)),
        result: 'succeeded',
      });
      await count(stats(MINUTE));
      expect(await countOf(run.id)).toBeNull();
    });

    it('[CL-TRV-23] leaves untouched the running run of another task', async () => {
      const run = await insertRun({ taskKey: 'purge' });
      await count(stats(MINUTE));
      expect(await countOf(run.id)).toBeNull();
    });

    it('[CL-TRV-23] changes no row when no run covers the calls, and only the count of the run that gets them', async () => {
      const run = await insertRun({
        finishedAt: new Date(at(HOUR)),
        result: 'succeeded',
        competitionDayOn: '2026-11-25',
        lastRefreshSeenAt: new Date(at(30 * MINUTE)),
        progressAt: new Date(at(40 * MINUTE)),
        cursor: 'page-3',
      });
      const before = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
      await count(stats(-DAY, HOUR + DAY));
      expect(await db.select().from(taskRuns).orderBy(asc(taskRuns.id))).toStrictEqual(before);
      await count(stats(MINUTE));
      expect(await db.select().from(taskRuns).orderBy(asc(taskRuns.id))).toStrictEqual([
        { ...run, probeCount: 1 },
      ]);
    });

    it('[CL-TRV-23] stops the count at the largest smallint, with no error', async () => {
      const run = await insertRun({ probeCount: SMALLINT_MAX - 1 });
      await count(stats(MINUTE, 2 * MINUTE));
      expect(await countOf(run.id)).toBe(SMALLINT_MAX);
      await count(stats(3 * MINUTE));
      expect(await countOf(run.id)).toBe(SMALLINT_MAX);
    });
  },
);
