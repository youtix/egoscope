import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, statsSourceVersions, taskRuns } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, setOwnerParam } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { Database } from '@/lib/db';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// An instant of November 2026.
const utc = (day: number, hours: number) => toEpochMs(Date.UTC(2026, 10, day) + hours * HOUR);
// March 2025: New York on summer time since the 9th, Paris on winter time until the 30th.
const march = (day: number, hours: number) => toEpochMs(Date.UTC(2025, 2, day) + hours * HOUR);
// The update due on 8 November 2026 at 15:00 in Paris.
const AT = utc(8, 14);
const SOURCE = 'sportsdataverse_espn' as const;
// The pass that started the runs written here.
const PASS_ID = '5b0e2c4d-8a17-4f36-9c21-3d7e6a9f0b58';

/** The status as a server instance loads it, over a fresh fake of the runtime cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache,stats-source');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_daily_status');
  return import('./daily-status');
}

describe('the status of the daily update', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let status: Awaited<ReturnType<typeof load>>;

  beforeEach(async () => {
    vi.stubGlobal(PROCESS_FAKE, undefined);
    status = await load();
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    onTestFinished(installFakeClock(fixedClock(AT)));
  }, DATABASE_TEST_TIMEOUT_MS);

  const state = async (at: number, timeZone = 'Europe/Paris') =>
    status.dailyUpdateState(db, { at: toEpochMs(at), timeZone });
  /** Writes a run of the update, started at `startedAt` unless it is null, and gives its id. */
  const insertRun = async (
    trigger: 'scheduled' | 'on_demand',
    startedAt: number | null,
    result: 'succeeded' | 'source_late' | null = null,
  ) => {
    const [run] = await db
      .insert(taskRuns)
      .values({
        taskKey: 'statistics-update',
        passId: startedAt === null ? null : PASS_ID,
        trigger,
        dueAt: new Date(startedAt ?? AT),
        startedAt: startedAt === null ? null : new Date(startedAt),
        finishedAt: result === null ? null : new Date(startedAt ?? AT),
        result,
      })
      .returning({ id: taskRuns.id });
    return run?.id ?? 0;
  };
  const setRun = async (id: number, change: Partial<typeof taskRuns.$inferInsert>) =>
    db.update(taskRuns).set(change).where(eq(taskRuns.id, id));

  it('[CL-TRV-23] gives the values of the status lines: waiting, then late, in the zone passed in', async () => {
    const none = await state(AT);
    const id = await insertRun('scheduled', AT);
    // Before any probe and any read of the publication, then after three probes.
    const unread = await state(AT + 30 * MINUTE);
    const seen = { probeCount: 3, lastRefreshSeenAt: new Date(utc(7, 12.5)) };
    await setRun(id, seen);
    await db.insert(statsSourceVersions).values({
      statsSource: SOURCE,
      resource: 'publication',
      version: 'publication r1',
      sourceRefreshedAt: new Date(utc(8, 11)),
      fetchedAt: new Date(AT + 20 * MINUTE),
    });
    const waiting = await state(AT + 80 * MINUTE);
    const inNewYork = await state(AT + 80 * MINUTE, 'America/New_York');
    // 03:00 on the 9th in Auckland: the day of the run, and of its cut-off, is the 9th there.
    const inAuckland = await state(AT + 80 * MINUTE, 'Pacific/Auckland');
    await setRun(id, { progressAt: new Date(AT + 90 * MINUTE) });
    const working = await state(AT + 90 * MINUTE);
    // At the cut-off it saw a refresh later than the one stored.
    const ended = { result: 'source_late', lastRefreshSeenAt: new Date(utc(8, 18)) } as const;
    await setRun(id, { ...ended, finishedAt: new Date(utc(8, 19)) });
    const late = await state(utc(8, 19));
    await setRun(id, { result: 'succeeded' });
    const succeeded = await state(utc(8, 19));
    // A scheduled run whose check failed before any work does not wait.
    await setRun(id, { progressAt: null, result: 'failed' });
    const failed = await state(utc(8, 19));

    const waitingLine = { kind: 'waiting', lastRefreshAt: utc(8, 11), probes: 3 } as const;
    expect([none, unread, waiting, inNewYork, inAuckland, working]).toStrictEqual([
      null,
      {
        kind: 'waiting',
        lastRefreshAt: null,
        probes: 0,
        nextProbeAt: AT + HOUR,
        cutoffAt: utc(8, 19),
      },
      { ...waitingLine, nextProbeAt: AT + 140 * MINUTE, cutoffAt: utc(8, 19) },
      { ...waitingLine, nextProbeAt: AT + 140 * MINUTE, cutoffAt: utc(9, 1) },
      { ...waitingLine, nextProbeAt: AT + 140 * MINUTE, cutoffAt: utc(9, 7) },
      null,
    ]);
    expect([late, succeeded, failed]).toStrictEqual([
      { kind: 'late', lastRefreshAt: utc(8, 18), nextAttemptAt: utc(9, 14) },
      null,
      null,
    ]);
  });

  it('[CL-TRV-23] [CL-TRV-30] reads the latest run that started, and sets the next attempt after a manual run at the first start time after it', async () => {
    await insertRun('scheduled', AT, 'source_late');
    // 09:00 in Paris on the 9th: a manual run that has started never waits for the source.
    const morning = await insertRun('on_demand', utc(9, 8));
    const started = await state(utc(9, 8));
    await setRun(morning, { result: 'source_late', finishedAt: new Date(utc(9, 8.5)) });
    const lateMorning = await state(utc(9, 9));
    // A manual run asked for and not started yet.
    await insertRun('on_demand', null);
    const requested = await state(utc(9, 9));
    // A manual run started at 15:00 itself stands for the day's run.
    await insertRun('on_demand', utc(9, 14), 'source_late');
    const late = await state(utc(9, 15));
    // Of two runs that started at one instant, the one written last.
    await insertRun('scheduled', utc(9, 14), 'succeeded');
    const tied = await state(utc(9, 15));

    const lastNight = { kind: 'late', lastRefreshAt: null } as const;
    expect([started, lateMorning, requested, late, tied]).toStrictEqual([
      null,
      { ...lastNight, nextAttemptAt: utc(9, 14) },
      { ...lastNight, nextAttemptAt: utc(9, 14) },
      { ...lastNight, nextAttemptAt: utc(10, 14) },
      null,
    ]);
  });

  it('[CL-TRV-23] [CL-TRV-30] counts the next attempt and the latest run from when a run started, not from when it was due', async () => {
    // A manual run asked for at 14:57 in Paris on the 8th and started at 15:03, after the start
    // time: the next attempt is the next day's.
    const manual = await insertRun('on_demand', AT + 3 * MINUTE, 'source_late');
    await setRun(manual, { dueAt: new Date(AT - 3 * MINUTE) });
    // The day's run, due at 15:00 and started at 15:02, before the manual run started.
    const daily = await insertRun('scheduled', AT + 2 * MINUTE, 'succeeded');
    await setRun(daily, { dueAt: new Date(AT) });
    // The stored publication, which gives the last refresh where the run saw none.
    await db.insert(statsSourceVersions).values({
      statsSource: SOURCE,
      resource: 'publication',
      version: 'publication r1',
      sourceRefreshedAt: new Date(utc(8, 11)),
      fetchedAt: new Date(AT),
    });

    await expect(state(AT + HOUR)).resolves.toStrictEqual({
      kind: 'late',
      lastRefreshAt: utc(8, 11),
      nextAttemptAt: utc(9, 14),
    });
  });

  it('[CL-TRV-23] takes the cut-off day and the probe grid of a waiting run from when it was due', async () => {
    // Due at 15:00 in Paris on the 8th, started at 09:15 there on the 9th, nothing read yet.
    const id = await insertRun('scheduled', utc(9, 8.25));
    await setRun(id, { dueAt: new Date(AT) });

    await expect(state(utc(9, 8.5))).resolves.toStrictEqual({
      kind: 'waiting',
      lastRefreshAt: null,
      probes: 0,
      nextProbeAt: utc(9, 9),
      cutoffAt: utc(8, 19),
    });
  });

  it('[CL-TRV-23] gives the worked instants of 15 March 2025 in Paris and in Los Angeles', async () => {
    // Due at 15:00 in Paris, 14:00 UTC, and at 15:00 in Los Angeles, 22:00 UTC.
    const paris = await insertRun('scheduled', march(15, 14));
    const parisWaiting = await state(march(15, 14.5));
    await setRun(paris, { result: 'source_late', finishedAt: new Date(march(15, 19)) });
    const parisLate = await state(march(15, 19));
    const losAngeles = await insertRun('scheduled', march(15, 22));
    const zone = 'America/Los_Angeles';
    const losAngelesWaiting = await state(march(15, 22.5), zone);
    await setRun(losAngeles, { result: 'source_late', finishedAt: new Date(march(16, 3)) });
    const losAngelesLate = await state(march(16, 3), zone);

    const unread = { kind: 'waiting', lastRefreshAt: null, probes: 0 } as const;
    expect([parisWaiting, parisLate, losAngelesWaiting, losAngelesLate]).toStrictEqual([
      { ...unread, nextProbeAt: march(15, 15), cutoffAt: march(15, 19) },
      { kind: 'late', lastRefreshAt: null, nextAttemptAt: march(16, 14) },
      { ...unread, nextProbeAt: march(15, 23), cutoffAt: march(16, 3) },
      { kind: 'late', lastRefreshAt: null, nextAttemptAt: march(16, 22) },
    ]);
  });

  it('[CL-TRV-23] [CL-TRV-30] takes the days of the runs in the zone passed in, where they differ from the UTC dates, and reads the runs of the update alone', async () => {
    const zone = 'Pacific/Honolulu';
    // A manual run started at 14:30 on the 8th in Honolulu, 00:30 UTC on the 9th.
    await insertRun('on_demand', utc(9, 0.5), 'source_late');
    const late = await state(utc(9, 0.75), zone);
    // The day's run, due at 15:00 on the 8th there, still waits at 00:30 on the 9th there.
    await insertRun('scheduled', utc(9, 1));
    // Read at 10:30 UTC, after its cut-off of 06:00 UTC: only a read on the next UTC date
    // tells the day the run was due from the day of the read, its window being 15:00 to 20:00.
    const waiting = await state(utc(9, 10.5), zone);
    // A run of another task that started after it.
    await db.insert(taskRuns).values({
      taskKey: 'purge',
      passId: PASS_ID,
      trigger: 'scheduled',
      dueAt: new Date(utc(9, 10.75)),
      startedAt: new Date(utc(9, 10.75)),
      finishedAt: new Date(utc(9, 10.8)),
      result: 'succeeded',
    });
    const besideAnother = await state(utc(9, 10.9), zone);

    const waitingLine = {
      kind: 'waiting',
      lastRefreshAt: null,
      probes: 0,
      nextProbeAt: utc(9, 11),
      cutoffAt: utc(9, 6),
    } as const;
    expect([late, waiting, besideAnother]).toStrictEqual([
      { kind: 'late', lastRefreshAt: null, nextAttemptAt: utc(9, 1) },
      waitingLine,
      waitingLine,
    ]);
  });

  it('[CL-TRV-23] reads the start, the cut-off and the probe interval from their parameters', async () => {
    await setOwnerParam(db, 'scheduler.statsUpdateCutoff', '21:00');
    await setOwnerParam(db, 'scheduler.statsUpdateTime', '16:00');
    await setOwnerParam(db, 'scheduler.statsProbeIntervalMinutes', 30);
    // Due at 16:00 in Paris on the 8th.
    const id = await insertRun('scheduled', utc(8, 15));

    const waiting = await state(utc(8, 15) + 10 * MINUTE);
    await setRun(id, { result: 'source_late', finishedAt: new Date(utc(8, 20)) });
    const late = await state(utc(8, 20));

    expect([waiting, late]).toStrictEqual([
      {
        kind: 'waiting',
        lastRefreshAt: null,
        probes: 0,
        nextProbeAt: utc(8, 15) + 30 * MINUTE,
        cutoffAt: utc(8, 20),
      },
      { kind: 'late', lastRefreshAt: null, nextAttemptAt: utc(9, 15) },
    ]);
  });

  it('[IHM-19] [CL-TRV-23] gives the last refresh whose data a run fetched for the home screen', async () => {
    const ended = (
      day: number,
      result: 'succeeded' | 'source_late' | 'failed',
      seen: number | null,
    ) =>
      ({
        taskKey: 'statistics-update',
        passId: PASS_ID,
        trigger: 'scheduled',
        dueAt: new Date(utc(day, 14)),
        startedAt: new Date(utc(day, 14)),
        finishedAt: new Date(utc(day, 16)),
        result,
        lastRefreshSeenAt: seen === null ? null : new Date(seen),
      }) as const;

    const before = await status.lastUpdateAt(db);
    // One run that succeeded, which saw the refresh of 12:00 UTC on 5 November.
    await db.insert(taskRuns).values(ended(5, 'succeeded', utc(5, 12)));
    const afterSuccess = await status.lastUpdateAt(db);
    await db.insert(taskRuns).values([
      ended(6, 'source_late', utc(6, 12)),
      ended(7, 'failed', utc(7, 12)),
      ended(8, 'succeeded', null),
      // Still waiting: it has seen a refresh that no run ingested yet.
      { ...ended(9, 'succeeded', utc(9, 12)), finishedAt: null, result: null },
    ]);

    expect(before).toBeNull();
    expect(afterSuccess).toBe(utc(5, 12));
    await expect(status.lastUpdateAt(db)).resolves.toBe(utc(6, 12));
  });
});
