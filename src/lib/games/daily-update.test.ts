import { and, asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  fetchQueueItems,
  games,
  incidents,
  playerDirectoryEntries,
  statsSourceVersions,
  taskRuns,
} from '@/lib/db';
import { ok } from '@/lib/result';
import { createFakeStatsSource } from '@/lib/stats-source';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertLeagueSeason,
  insertPlayer,
  leaguePlayerId,
} from '@/lib/testing';
import { addDays, fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import type { DailyUpdateRun } from './daily-update';
import type { FetchQueueHooks } from './types';
import type { Database } from '@/lib/db';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const utc = (month: number, day: number, hours: number) =>
  toEpochMs(Date.UTC(2026, month - 1, day) + hours * HOUR);
// The update due on 8 November 2026 at 15:00 in Paris, for the games of the 7th, whose
// threshold is 03:30 UTC on the 8th; the fake refreshed at 12:30 UTC.
const AT = utc(11, 8, 14);
const REFRESHED_AT = utc(11, 8, 12.5);
// Between the 2025-26 Finals and the first game of 2026-27, at 15:00 in Paris.
const SUMMER = utc(7, 1, 13);
const SOURCE = 'sportsdataverse_espn' as const;
// The pass that started the runs written here.
const PASS_ID = '5b0e2c4d-8a17-4f36-9c21-3d7e6a9f0b58';
const RUN: DailyUpdateRun = {
  at: AT,
  trigger: 'scheduled',
  competitionDay: toIsoDate('2026-11-07'),
  recentRuns: [],
  pendingCaseDays: new Map(),
};
/** A hook's acceptance, once the event loop turned, as a hook that writes would answer. */
async function accepted() {
  await Promise.resolve();
  return ok(undefined);
}
const QUIET: FetchQueueHooks = {
  onCasesChanged: async () => accepted(),
  onTeamHistoryChanged: async () => accepted(),
  onHistoryStored: async () => accepted(),
};
const unit = (kind: string, season: string | null, priority: number) => ({
  kind,
  season,
  gameId: null,
  isManualRefetch: false,
  priority,
});
// The current season's units of an update in 2026-27.
const DAILY = [unit('season_games', '2026-27', 2), unit('season_box_scores', '2026-27', 3)];
const RECORDS = unit('player_records', null, 2);

/** The update as a server instance loads it, over a fresh fake of the runtime cache. */
async function load(variables: Readonly<Record<string, string>> = {}) {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache,stats-source');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_daily_update');
  for (const [name, value] of Object.entries(variables)) {
    vi.stubEnv(name, value);
  }
  return { update: await import('./daily-update'), queue: await import('./fetch-queue') };
}

/** Records every statement sent through `db`. */
function recordStatements(db: Database, statements: string[]): void {
  Object.assign(db._.session, {
    logger: {
      logQuery: (query: string) => {
        statements.push(query);
      },
    },
  });
}

describe('the daily update', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let loaded: Awaited<ReturnType<typeof load>>;

  /** The world at `at`: the seasons stored, and the installation read finished. */
  const world = async (at: number, seasonsStored: readonly string[]) => {
    const clock = fixedClock(toEpochMs(at));
    onTestFinished(installFakeClock(clock));
    for (const season of seasonsStored) {
      await insertLeagueSeason(db, season);
    }
    const fetchedAt = new Date(at);
    const files = ['season_games', 'season_players'] as const;
    const read = ['2024-25', '2025-26'].flatMap((season) =>
      files.map((resource) => ({
        statsSource: SOURCE,
        resource,
        season,
        version: 'v1',
        fetchedAt,
      })),
    );
    await db.insert(statsSourceVersions).values(read);
  };
  const units = async () =>
    db
      .select({
        kind: fetchQueueItems.kind,
        season: fetchQueueItems.season,
        gameId: fetchQueueItems.gameId,
        isManualRefetch: fetchQueueItems.isManualRefetch,
        priority: fetchQueueItems.priority,
      })
      .from(fetchQueueItems)
      .orderBy(asc(fetchQueueItems.id));
  const plan = async (run: Partial<DailyUpdateRun> = {}, source = createFakeStatsSource()) =>
    loaded.update.planDailyUpdate(db, source, { ...RUN, ...run });
  const sourceLate = async () =>
    db
      .select({ openedAt: incidents.openedAt, status: incidents.status })
      .from(incidents)
      .where(
        and(eq(incidents.kind, 'stats_source_unavailable'), eq(incidents.causeKey, 'source_late')),
      );

  beforeEach(async () => {
    vi.stubGlobal(PROCESS_FAKE, undefined);
    loaded = await load();
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[STA-32] [STA-40] [CA-STA-11] queues the current season at levels 2 and 3, never one game nor a consolidated season, and finds the refresh', async () => {
    await world(AT, ['2025-26', '2026-27']);
    const source = createFakeStatsSource();
    const boxScores = vi.spyOn(source, 'getSeasonBoxScores');

    await expect(plan({}, source)).resolves.toStrictEqual(
      ok({ found: 'refresh', lastRefreshAt: REFRESHED_AT }),
    );
    await expect(units()).resolves.toStrictEqual([...DAILY, RECORDS]);
    const [run] = await db
      .insert(taskRuns)
      .values({
        taskKey: 'statistics-update',
        passId: PASS_ID,
        trigger: 'scheduled',
        dueAt: new Date(AT),
        startedAt: new Date(AT),
      })
      .returning({ id: taskRuns.id });
    const ctx = {
      db,
      source,
      deadline: toEpochMs(AT + HOUR),
      signal: new AbortController().signal,
    };
    const drained = await loaded.queue.processFetchQueue(
      { ...ctx, taskRunId: run?.id ?? 0 },
      QUIET,
    );

    expect(drained).toStrictEqual(ok({ processed: 3, drained: true }));
    expect(boxScores.mock.calls.map(([, request]) => request.season)).toStrictEqual(['2026-27']);
  });

  it('[CL-STA-30] [STA-33] [STA-35] between seasons, reads the finished season again while a game is not consolidated, or a box score is still awaited', async () => {
    await world(SUMMER, ['2025-26', '2026-27']);
    const summer = { at: SUMMER, competitionDay: toIsoDate('2026-06-30') };
    const [game] = await db
      .select({ id: games.id })
      .from(games)
      .where(and(eq(games.season, '2025-26'), eq(games.status, 'final')))
      .limit(1);
    const set = async (change: Partial<typeof games.$inferInsert>) => {
      await db.delete(fetchQueueItems).where(eq(fetchQueueItems.isManualRefetch, false));
      await db
        .update(games)
        .set(change)
        .where(eq(games.id, game?.id ?? 0));
      await plan(summer);
      return units();
    };
    // Thirty counted days before 1 July: the first day whose missing box score is awaited.
    const awaitedFrom = toIsoDate('2026-06-01');

    const consolidated = await set({ consolidatedAt: new Date(SUMMER) });
    const pending = await set({ consolidatedAt: null });
    const missing = { consolidatedAt: new Date(SUMMER), homeLinesPublished: false };
    const awaited = await set({ ...missing, gameDayOn: awaitedFrom });
    const unavailable = await set({ ...missing, gameDayOn: addDays(awaitedFrom, -1) });

    await expect(plan(summer)).resolves.toStrictEqual(
      ok({ found: 'no_competition_day', lastRefreshAt: REFRESHED_AT }),
    );
    const finished = unit('season_box_scores', '2025-26', 3);
    expect([consolidated, pending, awaited, unavailable]).toStrictEqual([
      [...DAILY, RECORDS],
      [...DAILY, finished, RECORDS],
      [...DAILY, finished, RECORDS],
      [...DAILY, RECORDS],
    ]);
  });

  it('[CL-STA-28] [CL-STA-30] queues both candidate seasons while the stored spans cannot tell the season', async () => {
    await world(SUMMER, []);

    await plan({ at: SUMMER, competitionDay: toIsoDate('2026-06-30') });

    await expect(units()).resolves.toStrictEqual([
      unit('season_games', '2025-26', 2),
      unit('season_games', '2026-27', 2),
      unit('season_box_scores', '2025-26', 3),
      unit('season_box_scores', '2026-27', 3),
      RECORDS,
    ]);
  });

  it('[CL-STA-29] [STA-42] [IMP-34] asks for the installation read until it is finished, then for each history, a pending case first', async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    await insertLeagueSeason(db, '2026-27');
    await insertLeagueSeason(db, '2025-26');
    await insertPlayer(db, { source: 'p01' });
    // His directory already names a season of his: his history still waits for the read.
    await db.insert(playerDirectoryEntries).values({
      statsSource: SOURCE,
      season: '2025-26',
      sourcePlayerRef: 'p01',
      displayName: 'Ansel Varga',
      searchNames: ['ansel varga'],
      fetchedAt: new Date(AT),
    });

    await plan({ pendingCaseDays: new Map([[leaguePlayerId('p01'), [toIsoDate('2025-11-01')]]]) });
    const reading = await units();
    await db.delete(fetchQueueItems).where(eq(fetchQueueItems.isManualRefetch, false));
    await world(AT, []);
    await plan({ pendingCaseDays: new Map([[leaguePlayerId('p01'), [toIsoDate('2025-11-01')]]]) });

    const installation = ['2025-26', '2024-25'].flatMap((season) => [
      unit('season_games', season, 5),
      unit('season_players', season, 5),
    ]);
    expect(reading).toStrictEqual([
      ...DAILY,
      RECORDS,
      unit('season_players', '2026-27', 5),
      ...installation,
    ]);
    await expect(units()).resolves.toStrictEqual([
      ...DAILY,
      RECORDS,
      unit('season_box_scores', '2025-26', 4),
    ]);
  });

  it('[STA-42] [CL-STA-29] sends one statement more for each followed player, two when his directory names a season not stored', async () => {
    await world(AT, ['2025-26', '2026-27']);
    // A stored refresh past the threshold: no run reads the publication.
    await db.insert(statsSourceVersions).values({
      statsSource: SOURCE,
      resource: 'publication',
      version: 'publication r1',
      sourceRefreshedAt: new Date(REFRESHED_AT),
      fetchedAt: new Date(AT),
    });
    const counted = async () => {
      const statements: string[] = [];
      recordStatements(db, statements);
      await plan();
      recordStatements(db, []);
      return statements.length;
    };
    const none = await counted();
    await insertPlayer(db, { source: 'p01' });
    const one = await counted();
    await insertPlayer(db, { source: 'p02' });
    await insertPlayer(db, { source: 'p03' });
    const three = await counted();
    await db.insert(playerDirectoryEntries).values(
      ['p01', 'p02', 'p03'].map((ref) => ({
        statsSource: SOURCE,
        season: '2025-26',
        sourcePlayerRef: ref,
        displayName: ref,
        searchNames: [ref],
        fetchedAt: new Date(AT),
      })),
    );
    const listed = await counted();
    // Each day again: his season is asked for at each update while no line of his is stored.
    const again = await counted();

    expect([one - none, three - none, listed - none, again - none]).toStrictEqual([1, 3, 6, 6]);
  });

  it('[CL-TRV-23] [CL-TRV-30] [TRV-33] finds no refresh before the threshold, a manual run adding no late day, then closes the incident when the refresh lands', async () => {
    await world(AT, ['2026-27']);
    const source = createFakeStatsSource();
    const reads = vi.spyOn(source, 'getPublication');
    source.refresh(utc(11, 8, 2));
    const lateBefore = [
      { competitionDayOn: toIsoDate('2026-11-06'), trigger: 'scheduled', result: 'succeeded' },
      { competitionDayOn: toIsoDate('2026-11-05'), trigger: 'scheduled', result: 'source_late' },
    ] as const;
    const noRefresh = ok({ found: 'no_refresh', lastRefreshAt: utc(11, 8, 2) });

    const manual = await plan({ trigger: 'on_demand', recentRuns: lateBefore }, source);
    const afterManual = await sourceLate();
    const cutOff = await plan({ recentRuns: lateBefore }, source);
    const afterCutOff = await sourceLate();
    source.refresh(REFRESHED_AT);
    const landed = await plan({ trigger: 'on_demand' }, source);
    const stored = await plan({}, source);

    const refresh = ok({ found: 'refresh', lastRefreshAt: REFRESHED_AT });
    expect([manual, cutOff, landed, stored]).toStrictEqual([
      noRefresh,
      noRefresh,
      refresh,
      refresh,
    ]);
    expect([afterManual, afterCutOff]).toStrictEqual([
      [],
      [{ openedAt: new Date(utc(11, 8, 2)), status: 'open' }],
    ]);
    await expect(sourceLate()).resolves.toStrictEqual([
      { openedAt: new Date(utc(11, 8, 2)), status: 'closed' },
    ]);
    // The scheduled run once the refresh is stored reads nothing more.
    expect(reads).toHaveBeenCalledTimes(3);
  });

  it('[STA-32] [CL-STA-29] answers that the source is not configured, and settles no late day', async () => {
    await world(AT, ['2026-27']);
    // A refused value makes the whole configuration invalid, the source's included.
    const broken = await load({ LOG_LEVEL: 'INFO' });
    const lateBefore = [
      { competitionDayOn: toIsoDate('2026-11-05'), trigger: 'scheduled', result: 'source_late' },
    ] as const;
    const source = createFakeStatsSource();
    source.refresh(utc(11, 8, 2));

    const answer = await broken.update.planDailyUpdate(db, source, {
      ...RUN,
      recentRuns: lateBefore,
    });

    expect(answer).toStrictEqual({ ok: false, error: { kind: 'not_configured' } });
    await expect(sourceLate()).resolves.toStrictEqual([]);
  });

  it('[CL-TRV-23] gives the values of the status lines: waiting, then late, in the zone passed in', async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const state = async (at: number, timeZone = 'Europe/Paris') =>
      loaded.update.dailyUpdateState(db, { at: toEpochMs(at), timeZone });
    const none = await state(AT);
    const [run] = await db
      .insert(taskRuns)
      .values({
        taskKey: 'statistics-update',
        passId: PASS_ID,
        trigger: 'scheduled',
        dueAt: new Date(AT),
        startedAt: new Date(AT),
      })
      .returning({ id: taskRuns.id });
    const id = run?.id ?? 0;
    // Before any probe and any read of the publication, then after three probes.
    const unread = await state(AT + 30 * MINUTE);
    const seen = { probeCount: 3, lastRefreshSeenAt: new Date(utc(11, 7, 12.5)) };
    await db.update(taskRuns).set(seen).where(eq(taskRuns.id, id));
    await db.insert(statsSourceVersions).values({
      statsSource: SOURCE,
      resource: 'publication',
      version: 'publication r1',
      sourceRefreshedAt: new Date(utc(11, 8, 11)),
      fetchedAt: new Date(AT + 20 * MINUTE),
    });
    const waiting = await state(AT + 80 * MINUTE);
    const inNewYork = await state(AT + 80 * MINUTE, 'America/New_York');
    // 03:00 on the 9th in Auckland: the day of the run, and of its cut-off, is the 9th there.
    const inAuckland = await state(AT + 80 * MINUTE, 'Pacific/Auckland');
    const progress = { progressAt: new Date(AT + 90 * MINUTE) };
    await db.update(taskRuns).set(progress).where(eq(taskRuns.id, id));
    const working = await state(AT + 90 * MINUTE);
    const ended = { finishedAt: new Date(utc(11, 8, 19)), result: 'source_late' } as const;
    await db.update(taskRuns).set(ended).where(eq(taskRuns.id, id));
    const late = await state(utc(11, 8, 19));
    await db.update(taskRuns).set({ result: 'succeeded' }).where(eq(taskRuns.id, id));
    const succeeded = await state(utc(11, 8, 19));
    // A manual run that has started never waits for the source.
    const manualAt = new Date(utc(11, 8, 20));
    await db.insert(taskRuns).values({
      taskKey: 'statistics-update',
      passId: PASS_ID,
      trigger: 'on_demand',
      dueAt: manualAt,
      startedAt: manualAt,
    });
    const manual = await state(utc(11, 8, 20));

    const ends = [working, succeeded, manual];
    expect([none, unread, waiting, inNewYork, inAuckland, late, ...ends]).toStrictEqual([
      null,
      {
        kind: 'waiting',
        lastRefreshAt: null,
        probes: 0,
        nextProbeAt: AT + HOUR,
        cutoffAt: utc(11, 8, 19),
      },
      {
        kind: 'waiting',
        lastRefreshAt: utc(11, 8, 11),
        probes: 3,
        nextProbeAt: AT + 140 * MINUTE,
        cutoffAt: utc(11, 8, 19),
      },
      {
        kind: 'waiting',
        lastRefreshAt: utc(11, 8, 11),
        probes: 3,
        nextProbeAt: AT + 140 * MINUTE,
        cutoffAt: utc(11, 9, 1),
      },
      {
        kind: 'waiting',
        lastRefreshAt: utc(11, 8, 11),
        probes: 3,
        nextProbeAt: AT + 140 * MINUTE,
        cutoffAt: utc(11, 9, 7),
      },
      { kind: 'late', lastRefreshAt: utc(11, 8, 11), nextAttemptAt: utc(11, 9, 14) },
      null,
      null,
      null,
    ]);
  });

  it('[IHM-19] [CL-TRV-23] gives the last refresh whose data a run fetched for the home screen', async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const ended = (
      day: number,
      result: 'succeeded' | 'source_late' | 'failed',
      seen: number | null,
    ) =>
      ({
        taskKey: 'statistics-update',
        passId: PASS_ID,
        trigger: 'scheduled',
        dueAt: new Date(utc(11, day, 14)),
        startedAt: new Date(utc(11, day, 14)),
        finishedAt: new Date(utc(11, day, 16)),
        result,
        lastRefreshSeenAt: seen === null ? null : new Date(seen),
      }) as const;

    const before = await loaded.update.lastUpdateAt(db);
    await db
      .insert(taskRuns)
      .values([
        ended(5, 'succeeded', utc(11, 5, 12)),
        ended(6, 'source_late', utc(11, 6, 12)),
        ended(7, 'failed', utc(11, 7, 12)),
        ended(8, 'succeeded', null),
      ]);

    expect(before).toBeNull();
    await expect(loaded.update.lastUpdateAt(db)).resolves.toBe(utc(11, 6, 12));
  });
});
