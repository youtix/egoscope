import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, incidents, journalEntries, schedulerLease, taskRuns } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { HandlerTable, TaskHandlers } from './registry';
import type { Database } from '@/lib/db';
import type { ChunkOutcome } from '@/lib/scheduler';
import type { EpochMs } from '@/lib/time';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const PASS = '00000000-0000-4000-8000-000000000004';
/** An instant of Monday 30 November 2026 in UTC, an hour behind Paris, by its hour and minute. */
const nov30 = (hour: number, minute = 0) => toEpochMs(Date.UTC(2026, 10, 30, hour, minute));

/** The run check as a deployment loads it, over the process's fake cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_test');
  vi.stubGlobal(PROCESS_FAKE, undefined);
  const { registry } = await import('./registry');
  const { runCheckAtOpening } = await import('./run-check');
  return { registry, runCheckAtOpening };
}

const succeed = async (): Promise<ChunkOutcome> => {
  await Promise.resolve();
  return { kind: 'done', result: 'succeeded' };
};
const nothingDue = async () => {
  await Promise.resolve();
  return null;
};
const ran: TaskHandlers = { run: succeed };
const dueInstant: TaskHandlers = { run: succeed, nextDueAt: nothingDue };

// Every task of Lot 2 built, each run succeeding at once, no due instant computed.
const HANDLERS: HandlerTable = {
  'statistics-update': {
    run: succeed,
    readyGuard: {
      call: async () => {
        await Promise.resolve();
        return { found: true };
      },
      check: async () => {
        await Promise.resolve();
        return { ready: true };
      },
    },
  },
  'statistics-fetch': dueInstant,
  'news-collection': ran,
  detection: ran,
  'classification-resume': dueInstant,
  'calendar-derivation': dueInstant,
  recalculation: dueInstant,
  'link-check': dueInstant,
  purge: ran,
  backup: ran,
  'game-tracking': dueInstant,
  'notification-dispatch': dueInstant,
};

describe('the run check at app opening', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    return database.close;
  }, DATABASE_TEST_TIMEOUT_MS);

  const insertSuccess = async (taskKey: 'news-collection' | 'purge' | 'backup', dueAt: EpochMs) =>
    db.insert(taskRuns).values({
      taskKey,
      trigger: 'scheduled',
      dueAt: new Date(dueAt),
      startedAt: new Date(dueAt),
      finishedAt: new Date(dueAt + MINUTE),
      result: 'succeeded',
      passId: PASS,
    });
  const missesOf = async () => {
    const entries = await db
      .select({ params: journalEntries.messageParams })
      .from(journalEntries)
      .where(eq(journalEntries.messageKey, 'task_run_missed'))
      .orderBy(asc(journalEntries.id));
    return entries.map(({ params }) => params);
  };
  const incidentsOf = async () => {
    const rows = await db.select().from(incidents).orderBy(asc(incidents.id));
    return rows.map(({ kind, causeKey, closedAt }) => ({ kind, causeKey, closedAt }));
  };
  const runsStartedSince = async (since: EpochMs) => {
    const runs = await db.select().from(taskRuns).orderBy(asc(taskRuns.id));
    return runs
      .filter(({ startedAt }) => startedAt !== null && startedAt.getTime() >= since)
      .map(({ taskKey, trigger, dueAt, startedAt, result }) => ({
        taskKey,
        trigger,
        dueAt,
        startedAt,
        result,
      }));
  };

  it('[TRV-31] [CA-TRV-10] journals the collection that the host missed while down, opens "task not run" and starts the catch-up collection at once when the app opens', async () => {
    const { registry, runCheckAtOpening } = await load();
    // The collection of Sunday, 23:00 in Paris, ran; the host was down at 16:30 on Monday,
    // and the owner opens the app at 19:00, past the occurrence and its two hours of margin.
    await insertSuccess('news-collection', toEpochMs(nov30(22) - 24 * HOUR));
    const opening = nov30(18);
    onTestFinished(installFakeClock(fixedClock(opening)));
    const collection = registry(2, HANDLERS).filter(({ key }) =>
      ['news-collection', 'detection'].includes(key),
    );

    expect(await runCheckAtOpening(db, opening, collection)).toStrictEqual({
      ok: true,
      caughtUp: ['news-collection'],
    });
    expect(await missesOf()).toStrictEqual([{ task: 'news-collection', dueAt: nov30(15, 30) }]);
    expect(await incidentsOf()).toStrictEqual([
      { kind: 'task_not_run', causeKey: 'news-collection', closedAt: new Date(opening) },
    ]);
    expect(await runsStartedSince(nov30(0))).toStrictEqual([
      {
        taskKey: 'news-collection',
        trigger: 'scheduled',
        dueAt: new Date(nov30(15, 30)),
        startedAt: new Date(opening),
        result: 'succeeded',
      },
      {
        taskKey: 'detection',
        trigger: 'scheduled',
        dueAt: new Date(opening),
        startedAt: new Date(opening),
        result: 'succeeded',
      },
    ]);
  });

  it('[TRV-31] checks nothing and starts no pass while a pass holds the lease', async () => {
    const { runCheckAtOpening } = await load();
    await insertSuccess('purge', toEpochMs(nov30(3) - 2 * 24 * HOUR));
    const opening = nov30(18);
    onTestFinished(installFakeClock(fixedClock(opening)));
    await db
      .insert(schedulerLease)
      .values({ id: 1, passId: PASS, expiresAt: new Date(opening + HOUR) });

    expect(await runCheckAtOpening(db, opening)).toStrictEqual({
      ok: false,
      error: { kind: 'lease_held' },
    });
    expect({ misses: await missesOf(), runs: await db.$count(taskRuns) }).toStrictEqual({
      misses: [],
      runs: 1,
    });
  });

  it("[TRV-31] checks the application's tasks, and starts the catch-up pass of the purge that it missed", async () => {
    const { runCheckAtOpening } = await load();
    // The purge of Saturday at 04:00 in Paris ran; those of Sunday and Monday did not.
    await insertSuccess('purge', toEpochMs(nov30(3) - 2 * 24 * HOUR));
    // The backup of Monday at 05:00 ran.
    await insertSuccess('backup', nov30(4));
    const opening = nov30(18);
    onTestFinished(installFakeClock(fixedClock(opening)));

    expect(await runCheckAtOpening(db, opening)).toStrictEqual({ ok: true, caughtUp: ['purge'] });
    expect(await missesOf()).toStrictEqual([
      { task: 'purge', dueAt: nov30(3) - 24 * HOUR },
      { task: 'purge', dueAt: nov30(3) },
    ]);
    // Its runs alone: the statistics update, never run, is due in the same pass.
    const runs = await runsStartedSince(opening);
    expect(runs.filter(({ taskKey }) => taskKey === 'purge')).toStrictEqual([
      {
        taskKey: 'purge',
        trigger: 'scheduled',
        dueAt: new Date(nov30(3)),
        startedAt: new Date(opening),
        result: 'succeeded',
      },
    ]);
  });

  it('[TRV-31] starts no pass when the check made no catch-up run due', async () => {
    const { registry, runCheckAtOpening } = await load();
    // A purge that never ran, due at once but never missed: the next tick runs it.
    const opening = nov30(18);
    onTestFinished(installFakeClock(fixedClock(opening)));

    expect(await runCheckAtOpening(db, opening, registry(1, HANDLERS))).toStrictEqual({
      ok: true,
      caughtUp: [],
    });
    expect({ misses: await missesOf(), runs: await db.$count(taskRuns) }).toStrictEqual({
      misses: [],
      runs: 0,
    });
  });
});
