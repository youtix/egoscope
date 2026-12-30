import { and, asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  fetchQueueItems,
  games,
  incidents,
  outboxFacts,
  playerDirectoryEntries,
  statsSourceVersions,
  taskRuns,
} from '@/lib/db';
import { open } from '@/lib/incidents';
import { ok } from '@/lib/result';
import { createFakeStatsSource } from '@/lib/stats-source';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertLeagueSeason,
  insertPlayer,
  leaguePlayerId,
  setOwnerParam,
} from '@/lib/testing';
import { addDays, fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import type { DailyUpdateRun } from './daily-update';
import type { FetchQueueHooks } from './types';
import type { Database } from '@/lib/db';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const HOUR = 3_600_000;
const utc = (month: number, day: number, hours: number) =>
  toEpochMs(Date.UTC(2026, month - 1, day) + hours * HOUR);
// The update due on 8 November 2026 at 15:00 in Paris, for the games of the 7th, whose
// threshold is 03:30 UTC on the 8th; the fake refreshed at 12:30 UTC.
const AT = utc(11, 8, 14);
const REFRESHED_AT = utc(11, 8, 12.5);
// Between the 2025-26 Finals and the first game of 2026-27, at 15:00 in Paris.
const SUMMER = utc(7, 1, 13);
const SOURCE = 'sportsdataverse_espn' as const;
// The last refresh before an incident "not refreshed since" of the tests that open one.
const SINCE = utc(11, 6, 12.5);
const OPENED = new Date(SINCE);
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

/** A player's entry in the directory of 2025-26, which names a season of his to fetch. */
const listed = (ref: string) => ({
  statsSource: SOURCE,
  season: '2025-26',
  sourcePlayerRef: ref,
  displayName: ref,
  searchNames: [ref],
  fetchedAt: new Date(AT),
});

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
  /** "Stats source unavailable" of the cause "not refreshed since", open since the 6th. */
  const openSourceLate = async () =>
    db.transaction(async (tx) =>
      open(tx, { kind: 'stats_source_unavailable', cause: 'source_late', since: SINCE }),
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
    const away = { homeLinesPublished: true, awayLinesPublished: false, gameDayOn: awaitedFrom };
    const awayAwaited = await set(away);
    // A postponed game is never consolidated: it keeps no season read.
    const postponed = await set({ status: 'postponed', consolidatedAt: null });

    await expect(plan(summer)).resolves.toStrictEqual(
      ok({ found: 'no_competition_day', lastRefreshAt: REFRESHED_AT }),
    );
    const finished = unit('season_box_scores', '2025-26', 3);
    expect([consolidated, pending, awaited, unavailable, awayAwaited, postponed]).toStrictEqual([
      [...DAILY, RECORDS],
      [...DAILY, finished, RECORDS],
      [...DAILY, finished, RECORDS],
      [...DAILY, RECORDS],
      [...DAILY, finished, RECORDS],
      [...DAILY, RECORDS],
    ]);
  });

  it('[CL-STA-30] [STA-35] takes the window of a missing box score in the zone of the owner, where his date is not the UTC date', async () => {
    // 15:00 on 1 July 2026 in Honolulu is 01:00 UTC on the 2nd: the owner's thirty counted days
    // start on 1 June, while those of the UTC date would start on 2 June.
    const at = utc(7, 2, 1);
    await world(at, ['2025-26', '2026-27']);
    await setOwnerParam(db, 'display.timeZone', 'Pacific/Honolulu');
    const [game] = await db
      .select({ id: games.id })
      .from(games)
      .where(and(eq(games.season, '2025-26'), eq(games.status, 'final')))
      .limit(1);
    // A consolidated final game of 1 June, whose home lines the source has not published.
    await db
      .update(games)
      .set({
        consolidatedAt: new Date(at),
        homeLinesPublished: false,
        gameDayOn: toIsoDate('2026-06-01'),
      })
      .where(eq(games.id, game?.id ?? 0));

    await expect(plan({ at, competitionDay: toIsoDate('2026-06-30') })).resolves.toStrictEqual(
      ok({ found: 'no_competition_day', lastRefreshAt: REFRESHED_AT }),
    );

    await expect(units()).resolves.toStrictEqual([
      ...DAILY,
      unit('season_box_scores', '2025-26', 3),
      RECORDS,
    ]);
  });

  it('[CL-STA-28] [CL-STA-30] queues both candidate seasons while the stored spans cannot tell the season, no game to judge a refresh by', async () => {
    await world(SUMMER, []);
    await openSourceLate();

    await expect(
      plan({ at: SUMMER, competitionDay: toIsoDate('2026-06-30') }),
    ).resolves.toStrictEqual(ok({ found: 'no_competition_day', lastRefreshAt: REFRESHED_AT }));

    await expect(units()).resolves.toStrictEqual([
      unit('season_games', '2025-26', 2),
      unit('season_games', '2026-27', 2),
      unit('season_box_scores', '2025-26', 3),
      unit('season_box_scores', '2026-27', 3),
      RECORDS,
    ]);
    await expect(sourceLate()).resolves.toStrictEqual([{ openedAt: OPENED, status: 'open' }]);
  });

  it('[CL-TRV-23] stores the publication it reads at the instant of the run', async () => {
    await world(AT, ['2026-27']);

    // The run's instant, five minutes after the instant of the clock.
    await plan({ at: toEpochMs(AT + HOUR / 12) });

    await expect(
      db
        .select({ fetchedAt: statsSourceVersions.fetchedAt })
        .from(statsSourceVersions)
        .where(eq(statsSourceVersions.resource, 'publication')),
    ).resolves.toStrictEqual([{ fetchedAt: new Date(AT + HOUR / 12) }]);
  });

  it('[CL-STA-30] takes the season of the date of the run, not of its competition day: the day after the last game of a closed season, the next one', async () => {
    // The last game of 2025-26 moved to 12 April 2026; the run of the 13th fetches that day.
    const at = utc(4, 13, 13);
    await world(at, ['2025-26', '2026-27']);
    const [game] = await db
      .select({ id: games.id })
      .from(games)
      .where(and(eq(games.season, '2025-26'), eq(games.status, 'final')))
      .limit(1);
    await db
      .update(games)
      .set({ gameDayOn: toIsoDate('2026-04-12'), consolidatedAt: null })
      .where(eq(games.id, game?.id ?? 0));

    await plan({ at, competitionDay: toIsoDate('2026-04-12') });

    await expect(units()).resolves.toStrictEqual([
      ...DAILY,
      unit('season_box_scores', '2025-26', 3),
      RECORDS,
    ]);
  });

  it('[CL-STA-30] reads no finished season again while the stored spans cannot tell the season', async () => {
    await world(SUMMER, []);
    // Only 2024-25 is stored, with games not yet consolidated: the season of July 2026 is
    // 2025-26 or 2026-27, and no season is taken for the finished one.
    await insertLeagueSeason(db, '2024-25');
    await db.update(games).set({ consolidatedAt: null }).where(eq(games.season, '2024-25'));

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
    await insertLeagueSeason(db, '2024-25');
    await insertPlayer(db, { source: 'p01' });
    // His directory already names two seasons of his: his history still waits for the read.
    await db.insert(playerDirectoryEntries).values(
      ['2024-25', '2025-26'].map((season) => ({
        statsSource: SOURCE,
        season,
        sourcePlayerRef: 'p01',
        displayName: 'Ansel Varga',
        searchNames: ['ansel varga'],
        fetchedAt: new Date(AT),
      })),
    );
    const pendingCaseDays = new Map([[leaguePlayerId('p01'), [toIsoDate('2025-11-01')]]]);
    const replan = async (days: DailyUpdateRun['pendingCaseDays']) => {
      await db.delete(fetchQueueItems).where(eq(fetchQueueItems.isManualRefetch, false));
      await plan({ pendingCaseDays: days });
      return units();
    };

    await plan({ pendingCaseDays });
    const reading = await units();
    await world(AT, []);
    const withCase = await replan(pendingCaseDays);
    const withoutCase = await replan(new Map());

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
    expect([withCase, withoutCase]).toStrictEqual([
      [
        ...DAILY,
        RECORDS,
        unit('season_box_scores', '2025-26', 4),
        unit('season_box_scores', '2024-25', 5),
      ],
      [
        ...DAILY,
        RECORDS,
        unit('season_box_scores', '2025-26', 5),
        unit('season_box_scores', '2024-25', 5),
      ],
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
    await db.insert(playerDirectoryEntries).values(['p01', 'p02', 'p03'].map((ref) => listed(ref)));
    const named = await counted();
    // Each day again: the season is asked for at each update while its box scores are not read.
    const again = await counted();

    expect([one - none, three - none, named - none, again - none]).toStrictEqual([1, 3, 6, 6]);
  });

  // The refresh of 02:00 UTC on the 8th is before the threshold of the 7th, 03:30 UTC.
  it.each([
    { found: 'refresh', refreshedAt: REFRESHED_AT, at: AT, day: '2026-11-07' },
    { found: 'no_refresh', refreshedAt: utc(11, 8, 2), at: AT, day: '2026-11-07' },
    {
      found: 'no_competition_day',
      refreshedAt: utc(11, 8, 2),
      at: utc(11, 10, 14),
      day: '2026-11-09',
    },
  ] as const)(
    '[STA-32] [CL-TRV-23] [CL-STA-29] queues the update and the histories on a scheduled or manual run that finds $found',
    async ({ found, refreshedAt, at, day }) => {
      await world(at, ['2025-26', '2026-27']);
      await insertPlayer(db, { source: 'p01' });
      await db.insert(playerDirectoryEntries).values(listed('p01'));
      const source = createFakeStatsSource();
      source.refresh(refreshedAt);
      const queuedBy = async (trigger: DailyUpdateRun['trigger']) => {
        await db.delete(fetchQueueItems).where(eq(fetchQueueItems.isManualRefetch, false));
        const run = { at, competitionDay: toIsoDate(day), trigger };
        await expect(plan(run, source)).resolves.toStrictEqual(
          ok({ found, lastRefreshAt: refreshedAt }),
        );
        return units();
      };

      const scheduled = await queuedBy('scheduled');
      const manual = await queuedBy('on_demand');

      const queued = [...DAILY, RECORDS, unit('season_box_scores', '2025-26', 5)];
      expect([scheduled, manual]).toStrictEqual([queued, queued]);
    },
  );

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

  it('[CL-TRV-23] [STA-37] [TEL-15] closes the incident after a day without games once a refresh passed the threshold of the last day with games, in the pass of the run', async () => {
    // Due on the 10th: no game on the 9th; the last games are those of the 7th, threshold 03:30
    // UTC on the 8th.
    const tenth = { at: utc(11, 10, 14), competitionDay: toIsoDate('2026-11-09') };
    await world(tenth.at, ['2026-27']);
    await openSourceLate();
    const source = createFakeStatsSource();
    const reads = vi.spyOn(source, 'getPublication');
    source.refresh(utc(11, 8, 2));

    const before = await plan(tenth, source);
    const kept = await sourceLate();
    source.refresh(utc(11, 10, 12.5));
    const landed = await plan({ ...tenth, passId: PASS_ID }, source);
    const again = await plan(tenth, source);

    expect([before, landed, again]).toStrictEqual([
      ok({ found: 'no_competition_day', lastRefreshAt: utc(11, 8, 2) }),
      ok({ found: 'no_competition_day', lastRefreshAt: utc(11, 10, 12.5) }),
      ok({ found: 'no_competition_day', lastRefreshAt: utc(11, 10, 12.5) }),
    ]);
    expect(kept).toStrictEqual([{ openedAt: OPENED, status: 'open' }]);
    await expect(sourceLate()).resolves.toStrictEqual([{ openedAt: OPENED, status: 'closed' }]);
    // The incident opened outside any pass, and closed in the pass of the run that saw the refresh.
    await expect(
      db
        .select({ kind: outboxFacts.kind, passId: outboxFacts.passId })
        .from(outboxFacts)
        .orderBy(asc(outboxFacts.id)),
    ).resolves.toStrictEqual([
      { kind: 'incident_opened', passId: null },
      { kind: 'incident_closed', passId: PASS_ID },
    ]);
    // Once a refresh past that threshold is stored, a day without games reads nothing.
    expect(reads).toHaveBeenCalledTimes(2);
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
});
