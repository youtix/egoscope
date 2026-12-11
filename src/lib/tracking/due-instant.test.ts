import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { cases, createTestDatabase, taskRuns } from '@/lib/db';
import { setParam } from '@/lib/params';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAwaitingCaseWithEvent,
  insertBoxScores,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  leaguePlayerId,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { nextDueAt } from './due-instant';

import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const MONTH_MS = 30 * 86_400_000;
const P01 = leaguePlayerId('p01');
// Sunday 8 November 2026, noon in New York: team 1 plays next on the 10th and the 13th.
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
// The default delay of the daily statistics update after the last tip-off (STA-32).
const DEFAULT_DELAY_HOURS = 3;
// The database pass that ran a task.
const RUN_PASS_ID = '00000000-0000-4000-8000-0000000000b2';

describe('when game-tracking is next due', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  // The scheduled starts of team 1's games of 10 and 13 November.
  let firstStart: EpochMs;
  let secondStart: EpochMs;
  let secondGameId: number;

  /**
   * His tracked case created now from an article of this morning unless `publishedAt` says
   * otherwise, awaiting the game of the 10th, `overrides` replacing any column.
   */
  const awaitingCase = async (
    overrides: Partial<typeof cases.$inferInsert> = {},
    publishedAt = toEpochMs(NOW - HOUR_MS),
  ) => {
    const written = await insertAwaitingCaseWithEvent(db, {
      playerId: P01,
      createdAt: NOW,
      publishedAt,
      overrides,
    });
    return written.case.id;
  };
  /** A run of `taskKey` that started at `startedAt` and succeeded a minute later. */
  const ranAt = async (
    startedAt: number,
    taskKey: (typeof taskRuns.$inferInsert)['taskKey'] = 'game-tracking',
  ) =>
    db.insert(taskRuns).values({
      taskKey,
      trigger: 'scheduled',
      dueAt: new Date(startedAt),
      passId: RUN_PASS_ID,
      startedAt: new Date(startedAt),
      finishedAt: new Date(startedAt + MINUTE_MS),
      result: 'succeeded',
    });
  const dueOf = (startAt: EpochMs) => toEpochMs(startAt + DEFAULT_DELAY_HOURS * HOUR_MS);

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertEventType(db);
    await insertLeagueSeason(db, '2026-27');
    await insertPlayer(db);
    await insertBoxScores(db, { playerId: P01, source: 'p01', season: '2026-27' });
    ({ scheduledStartAt: firstStart } = await teamOneGameOn(db, '2026-11-10'));
    ({ scheduledStartAt: secondStart, gameId: secondGameId } = await teamOneGameOn(
      db,
      '2026-11-13',
    ));
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[CL-TRV-08] is not due while no tracked case awaits its game, whatever the historical cases', async () => {
    await awaitingCase({ origin: 'historical' });

    await expect(nextDueAt(db)).resolves.toBeNull();
  });

  it("[CL-TRV-08] [STA-32] is due at the availability of an awaiting case's statistics, its start plus the delay in force", async () => {
    await awaitingCase();
    await expect(nextDueAt(db)).resolves.toBe(dueOf(firstStart));

    const delayHours = 5;
    await db.transaction(async (tx) =>
      setParam(tx, { key: 'games.dailyUpdateDelayHours', value: delayHours, expectedVersion: 0 }),
    );

    await expect(nextDueAt(db)).resolves.toBe(firstStart + delayHours * HOUR_MS);
  });

  it('[CL-TRV-08] never gives an instant that game-tracking has started at, other tasks aside', async () => {
    await awaitingCase();
    await ranAt(dueOf(firstStart) + HOUR_MS, 'purge');
    await ranAt(dueOf(firstStart) - 1);
    await expect(nextDueAt(db)).resolves.toBe(dueOf(firstStart));

    await ranAt(dueOf(firstStart));

    await expect(nextDueAt(db)).resolves.toBeNull();
  });

  it('[CL-TRV-08] gives the earliest instant still to process of several awaiting cases', async () => {
    await awaitingCase({ createdAt: new Date(NOW + HOUR_MS) });
    await awaitingCase({ measuredGameId: secondGameId });
    await expect(nextDueAt(db)).resolves.toBe(dueOf(firstStart));

    await ranAt(dueOf(firstStart));

    await expect(nextDueAt(db)).resolves.toBe(dueOf(secondStart));
  });

  it("[CL-SUI-13] takes the measured game's start before the expected game's", async () => {
    await awaitingCase({ measuredGameId: secondGameId });

    await expect(nextDueAt(db)).resolves.toBe(dueOf(secondStart));
  });

  it('[CL-TRV-08] leaves out a tracked case that no longer awaits its game, and one whose game is not known', async () => {
    const measured = await awaitingCase();
    await db
      .update(cases)
      .set({
        status: 'not_measurable',
        statusReason: 'insufficient_baseline',
        measuredGameId: secondGameId,
      })
      .where(eq(cases.id, measured));
    // No game of his team follows a reference instant after the stored season.
    await awaitingCase({}, toEpochMs(Date.UTC(2027, 11, 1, 12, 0)));

    await expect(nextDueAt(db)).resolves.toBeNull();
  });

  it('[CL-TRV-08] gives the instant that the creation of a tracked case pulled the wake plan to', async () => {
    vi.resetModules();
    vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
    vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_tracking_due_instant');
    vi.stubGlobal(PROCESS_FAKE, undefined);
    const { createTrackedCase } = await import('./create');
    const { readPlan, writePlan } = await import('@/lib/wake-plan');
    const { nextDueAt: freshNextDueAt } = await import('./due-instant');
    // A plan that a tick trusts, where only the purge is due, a month later.
    const purgeDueAt = toEpochMs(NOW + MONTH_MS);
    await writePlan({
      computedAt: NOW,
      entries: [{ task: 'purge', dueAt: purgeDueAt }],
      probes: [],
    });
    const caseId = await awaitingCase();

    await db.transaction(async (tx) => createTrackedCase(tx, caseId));

    const reading = await readPlan(NOW);
    const wake = reading.ok
      ? reading.plan.entries.find(({ task }) => task === 'game-tracking')
      : undefined;
    expect(wake?.dueAt).toBe(dueOf(firstStart));
    await expect(freshNextDueAt(db)).resolves.toBe(wake?.dueAt);
  });
});
