import { and, asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  boxScores,
  createTestDatabase,
  fetchQueueItems,
  games as gameRows,
  parameterOverrides,
  statsSourceVersions,
  taskRuns,
} from '@/lib/db';
import { listOpen } from '@/lib/incidents';
import { err, ok } from '@/lib/result';
import { createFakeStatsSource } from '@/lib/stats-source';
import { DATABASE_TEST_TIMEOUT_MS, insertPlayer, leaguePlayerId } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { StoreRefusal } from './fetch-ingest';
import type { FetchPriority } from './fetch-queue';
import type { postpone } from './fetch-requests';
import type { FetchQueueHooks } from './types';
import type { Database } from '@/lib/db';
import type { FakeStatsSource, Season, StatsSource } from '@/lib/stats-source';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = toEpochMs(Date.UTC(2026, 10, 25, 9));
// The run of the statistics fetch that reads the queue, started when it was due.
const RUNNING = {
  trigger: 'scheduled',
  dueAt: new Date(NOW),
  startedAt: new Date(NOW),
  passId: '5b0e2c4d-8a17-4f36-9c21-3d7e6a9f0b58',
} as const;
const FAR = toEpochMs(NOW + 3 * DAY);
// The renewal of the quota's day that follows NOW, to which the quota guard defers a unit.
const RENEWAL = toEpochMs(Date.UTC(2026, 10, 26));
// The states a unit waits in: deferred by the guard or put back, which records no reason,
// after outages in a row, or for a quota answer of the source (STA-36, STA-39).
const WAITS = {
  deferred: { waitReason: null, attempts: 0, failingSince: null },
  outage: { waitReason: 'outage', attempts: 2, failingSince: new Date(NOW - HOUR) },
  quota: { waitReason: 'quota', attempts: 0, failingSince: null },
} as const;
// The wake plan a pass left: only the purge is due, three days later.
const PLAN = { computedAt: NOW, entries: [{ task: 'purge', dueAt: FAR }], probes: [] } as const;
// The default retry interval of the statistics source (STA-36).
const RETRY_INTERVAL_MS = 4 * HOUR;
// The attempts of a unit that meets outages in a row, in hours after the first: 1 hour later,
// then every 4 hours; the fifth, 13 hours after the first, opens the incident (STA-36, STA-37).
const OUTAGE_ATTEMPT_HOURS = [0, 1, 5, 9, 13];
// The instant of the fifth outage, when "Stats source unavailable" opens.
const INCIDENT_AT = toEpochMs(NOW + 13 * HOUR);
// A retry interval of the owner's, other than the default (STA-36).
const OWNER_RETRY_INTERVAL_HOURS = 2.5;
// Checks of a run's signal, far more than any run of these tests makes: a run that spins on
// the fixed clock fails then, since no timer, the test's time limit included, fires while it
// spins.
const MAX_SIGNAL_CHECKS = 500;
const LAST_SEASON = '2025-26';
const PAST_SEASON = '2024-25';
// The season of the player file that a run reads: the coming one at the tests' instant.
const COMING_SEASON = '2026-27';
const P01 = leaguePlayerId('p01');
// The scope of a season's whole file: no one game, no manual refetch.
const SEASON_FILE = { gameId: null, isManualRefetch: false };
// The lines of p01 that the fake source's box scores of 2024-25 hold.
const P01_LINES_OF_PAST_SEASON = 16;
// A past season read whole, no unit left: the versions of its schedule, its lines and its
// directory, every line of p01, and his history stored once.
const PAST_SEASON_STORED = {
  units: [],
  versions: [
    { resource: 'season_box_scores', version: 'season_box_scores 2024-25 r1' },
    { resource: 'season_games', version: 'season_games 2024-25 r1' },
    { resource: 'season_players', version: 'season_players 2024-25 r1' },
  ],
  linesOfP01: P01_LINES_OF_PAST_SEASON,
  historyStored: [P01],
};

/** A run's signal, which fails the run once checked more than `MAX_SIGNAL_CHECKS` times. */
const spinGuard = (): AbortSignal => {
  const checks = Array.from({ length: MAX_SIGNAL_CHECKS }, () => false).values();
  return Object.defineProperty(new AbortController().signal, 'aborted', {
    get: () => checks.next().value ?? expect.unreachable('the run spun'),
  });
};

/** The source, each file it is asked for noted in `calls` as its read and season. */
function recorded(source: FakeStatsSource, calls: string[]): StatsSource {
  return {
    ...source,
    getSeasonGames: async (ctx, request) => {
      calls.push(`games ${request.season}`);
      return source.getSeasonGames(ctx, request);
    },
    getSeasonBoxScores: async (ctx, request) => {
      calls.push(`box_scores ${request.season}`);
      return source.getSeasonBoxScores(ctx, request);
    },
    getSeasonPlayers: async (ctx, request) => {
      calls.push(`directory ${request.season}`);
      return source.getSeasonPlayers(ctx, request);
    },
    getPlayerRecords: async (ctx, request) => {
      calls.push('records');
      return source.getPlayerRecords(ctx, request);
    },
  };
}

/** A hook's acceptance, once the event loop turned, as a hook that writes would answer. */
async function accepted() {
  await Promise.resolve();
  return ok(undefined);
}

/** The fetch queue, its requests and the wake plan, over a fresh fake of the runtime cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_fetch_requests');
  return {
    queue: await import('./fetch-queue'),
    requests: await import('./fetch-requests'),
    wakePlan: await import('@/lib/wake-plan'),
  };
}

describe('the requests of the fetch queue', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let clock: ReturnType<typeof fixedClock>;
  let fake: FakeStatsSource;
  let loaded: Awaited<ReturnType<typeof load>>;
  let taskRunId: number;
  let historyStored: string[];
  let calls: string[];

  beforeEach(async () => {
    vi.stubGlobal(PROCESS_FAKE, undefined);
    clock = fixedClock(NOW);
    onTestFinished(installFakeClock(clock));
    loaded = await load();
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await loaded.wakePlan.writePlan(PLAN);
    fake = createFakeStatsSource();
    historyStored = [];
    calls = [];
    const runs = await db
      .insert(taskRuns)
      .values({ taskKey: 'statistics-fetch', ...RUNNING })
      .returning({ id: taskRuns.id });
    taskRunId = runs[0]?.id ?? 0;
  }, DATABASE_TEST_TIMEOUT_MS);

  const context = () => ({
    db,
    source: recorded(fake, calls),
    deadline: toEpochMs(clock.now() + DAY),
    signal: spinGuard(),
    taskRunId,
  });
  const hooks: FetchQueueHooks = {
    onCasesChanged: async () => accepted(),
    onTeamHistoryChanged: async () => accepted(),
    onHistoryStored: async (_tx, playerId) => {
      historyStored.push(playerId);
      return accepted();
    },
  };
  const run = async () => loaded.queue.processFetchQueue(context(), hooks);
  const enqueue = async (
    kind: 'season_games' | 'season_box_scores' | 'season_players',
    season: Season,
    priority: 3 | 4,
  ) => loaded.queue.enqueue(db, { kind, season, isManualRefetch: false, priority });
  const units = async () => db.select().from(fetchQueueItems).orderBy(asc(fetchQueueItems.id));
  const unitScopes = async () => {
    const pending = await units();
    return pending.map(({ kind, season, priority }) => ({ kind, season, priority }));
  };
  const openIncidents = async () => {
    const open = await listOpen(db);
    return open.map(({ kind, causeKey }) => `${kind}/${causeKey}`);
  };
  const planEntries = async () => {
    const reading = await loaded.wakePlan.readPlan(clock.now());
    return reading.ok ? reading.plan.entries : reading.error;
  };
  /**
   * What the past season stores: its units, the versions of its files, the number of p01's
   * lines in its games, and the players whose history the run stored.
   */
  const pastSeason = async () => {
    const lines = await db
      .select({ id: boxScores.id })
      .from(boxScores)
      .innerJoin(gameRows, eq(gameRows.id, boxScores.gameId))
      .where(and(eq(boxScores.playerId, P01), eq(gameRows.season, PAST_SEASON)));
    return {
      units: await units(),
      versions: await db
        .select({ resource: statsSourceVersions.resource, version: statsSourceVersions.version })
        .from(statsSourceVersions)
        .where(eq(statsSourceVersions.season, PAST_SEASON))
        .orderBy(asc(statsSourceVersions.resource)),
      linesOfP01: lines.length,
      historyStored,
    };
  };
  /** Follows p01 and stores the last season's games, which give the teams of the past one. */
  const followWithTeams = async () => {
    await insertPlayer(db, { source: 'p01' });
    await enqueue('season_games', LAST_SEASON, 3);
    await run();
  };
  /**
   * Makes the past season's games meet an outage at each of their attempts, five in a row,
   * so that "Stats source unavailable" opens at the fifth (STA-36, STA-37).
   */
  const failUntilIncident = async () => {
    fake.inject({ kind: 'outage', times: OUTAGE_ATTEMPT_HOURS.length });
    await enqueue('season_games', PAST_SEASON, 4);
    for (const hours of OUTAGE_ATTEMPT_HOURS) {
      clock.advance(NOW + hours * HOUR - clock.now());
      await run();
    }
  };

  it("[STA-36] [JOU-13] [STA-08] postpones a refused unit by the retry interval of the registry, pulls the wake plan to it, and requests its season's games at its level for unknown teams and games not stored only", async () => {
    await db
      .insert(parameterOverrides)
      .values({ parameterKey: 'games.retryIntervalHours', value: OWNER_RETRY_INTERVAL_HOURS });
    await enqueue('season_box_scores', LAST_SEASON, 4);
    const pending = await units();
    const leased = pending.map((row) => ({ ...row, kind: 'season_box_scores' as const }));
    const postponed = async (refusal: Parameters<typeof postpone>[2]['refusal']) => {
      for (const unit of leased) {
        await loaded.requests.postpone(context(), unit, { refusal, season: LAST_SEASON });
      }
      const after = await units();
      const scopes = after.map(({ kind, season, gameId, isManualRefetch, priority }) => ({
        kind,
        season,
        gameId,
        isManualRefetch,
        priority,
      }));
      return [scopes, after];
    };
    await loaded.wakePlan.writePlan(PLAN);
    const retryAt = NOW + OWNER_RETRY_INTERVAL_HOURS * HOUR;

    await expect(postponed({ kind: 'player_not_found' })).resolves.toMatchObject([
      [{ kind: 'season_box_scores', season: LAST_SEASON, ...SEASON_FILE, priority: 4 }],
      [{ nextAttemptAt: new Date(retryAt), leaseExpiresAt: null }],
    ]);
    await expect(planEntries()).resolves.toStrictEqual([
      { task: 'purge', dueAt: FAR },
      { task: 'statistics-fetch', dueAt: retryAt },
    ]);
    const waitingForGames: readonly Parameters<typeof postpone>[2]['refusal'][] = [
      { kind: 'unknown_teams', teams: ['1'] },
      { kind: 'games_not_stored' },
    ];
    for (const refusal of waitingForGames) {
      await db.delete(fetchQueueItems).where(eq(fetchQueueItems.kind, 'season_games'));
      const [requested] = await postponed(refusal);
      expect(requested).toStrictEqual([
        { kind: 'season_box_scores', season: LAST_SEASON, ...SEASON_FILE, priority: 4 },
        { kind: 'season_games', season: LAST_SEASON, ...SEASON_FILE, priority: 4 },
      ]);
    }
    await expect(planEntries()).resolves.toStrictEqual([
      { task: 'purge', dueAt: FAR },
      { task: 'statistics-fetch', dueAt: NOW },
    ]);
  });

  it('[STA-40] [TRV-25] [STA-36] records several needs in one statement, raising a pending unit that keeps its retry, and pulls the wake plan once to their earliest next attempt', async () => {
    await enqueue('season_games', PAST_SEASON, 4);
    await db
      .update(fetchQueueItems)
      .set({ nextAttemptAt: new Date(NOW + HOUR) })
      .where(eq(fetchQueueItems.season, PAST_SEASON));
    await loaded.wakePlan.writePlan(PLAN);
    const statements: string[] = [];
    Object.assign(db._.session, {
      logger: {
        logQuery: (query: string) => {
          statements.push(query);
        },
      },
    });
    const need = { ...SEASON_FILE, priority: 3 } as const;

    await expect(
      loaded.requests.request(db, [
        { ...need, kind: 'season_games', season: PAST_SEASON },
        { ...need, kind: 'season_box_scores', season: LAST_SEASON },
      ]),
    ).resolves.toBe(NOW);
    expect(statements).toHaveLength(1);
    await expect(planEntries()).resolves.toStrictEqual([
      { task: 'purge', dueAt: FAR },
      { task: 'statistics-fetch', dueAt: NOW },
    ]);
    await expect(units()).resolves.toMatchObject([
      {
        kind: 'season_games',
        season: PAST_SEASON,
        priority: 3,
        nextAttemptAt: new Date(NOW + HOUR),
      },
      { kind: 'season_box_scores', season: LAST_SEASON, priority: 3, nextAttemptAt: new Date(NOW) },
    ]);
  });

  // A unit raised from a later level to 1 or 2 that waits for no setback is due at once;
  // a unit already at level 2 had the reserve, and a retry or a source's quota is kept.
  it.each<{
    wait: keyof typeof WAITS;
    from: FetchPriority;
    to: FetchPriority;
    until: number;
    due: number;
    when: string;
  }>([
    { wait: 'deferred', from: 3, to: 2, until: RENEWAL, due: NOW, when: 'now' },
    { wait: 'deferred', from: 3, to: 3, until: RENEWAL, due: RENEWAL, when: 'kept' },
    { wait: 'deferred', from: 2, to: 1, until: RENEWAL, due: RENEWAL, when: 'kept' },
    { wait: 'deferred', from: 4, to: 1, until: NOW - HOUR, due: NOW - HOUR, when: 'kept' },
    { wait: 'outage', from: 3, to: 1, until: NOW + HOUR, due: NOW + HOUR, when: 'kept' },
    { wait: 'quota', from: 3, to: 1, until: RENEWAL, due: RENEWAL, when: 'kept' },
  ])(
    '[STA-39] [STA-40] [STA-36] [CL-STA-15] requests a unit at level $from that waits as $wait again at level $to, its next attempt $when and the wake plan pulled to it',
    async ({ wait, from, to, until, due }) => {
      const scope = { kind: 'season_games', season: PAST_SEASON, isManualRefetch: false } as const;
      await db.insert(fetchQueueItems).values({
        ...scope,
        ...WAITS[wait],
        statsSource: 'sportsdataverse_espn',
        priority: from,
        nextAttemptAt: new Date(until),
      });

      await expect(loaded.queue.enqueue(db, { ...scope, priority: to })).resolves.toBe(due);
      await expect(units()).resolves.toMatchObject([
        { ...scope, ...WAITS[wait], priority: to, nextAttemptAt: new Date(due) },
      ]);
      await expect(planEntries()).resolves.toStrictEqual([
        { task: 'purge', dueAt: FAR },
        { task: 'statistics-fetch', dueAt: due },
      ]);
    },
  );

  it('[JOU-13] [STA-36] requests, for a player file that names a team not stored yet, the games of the season it read, its unit having none', async () => {
    await loaded.queue.enqueue(db, { kind: 'player_records', isManualRefetch: false, priority: 2 });
    const pending = await units();
    const refusal: StoreRefusal = { kind: 'unknown_teams', teams: ['1'] };

    for (const file of pending) {
      const unit = { ...file, kind: 'player_records' as const };
      await loaded.requests.postpone(context(), unit, { refusal, season: COMING_SEASON });
    }

    await expect(units()).resolves.toMatchObject([
      { kind: 'player_records', season: null, priority: 2 },
      { kind: 'season_games', season: COMING_SEASON, ...SEASON_FILE, priority: 2 },
    ]);
  });

  it("[STA-08] [STA-42] [CL-STA-25] [STA-39] reads no lines of a season before its games, requests them at the unit's level, then stores every line with the file's version", async () => {
    await followWithTeams();
    await enqueue('season_box_scores', PAST_SEASON, 3);

    await expect(run()).resolves.toStrictEqual(ok({ processed: 2, drained: true }));
    expect(calls).toStrictEqual(['games 2025-26', 'games 2024-25']);
    await expect(pastSeason()).resolves.toMatchObject({
      units: [
        {
          kind: 'season_box_scores',
          season: PAST_SEASON,
          nextAttemptAt: new Date(NOW + RETRY_INTERVAL_MS),
          leaseExpiresAt: null,
        },
      ],
      versions: [{ resource: 'season_games', version: 'season_games 2024-25 r1' }],
      linesOfP01: 0,
      historyStored: [],
    });
    clock.advance(RETRY_INTERVAL_MS);

    await expect(run()).resolves.toStrictEqual(ok({ processed: 1, drained: true }));
    await expect(pastSeason()).resolves.toStrictEqual(PAST_SEASON_STORED);
  });

  it('[STA-08] [STA-36] [CL-STA-25] [STA-39] reads no lines of a season while its games wait after an outage, until the games are stored', async () => {
    await followWithTeams();
    await enqueue('season_games', PAST_SEASON, 4);
    await enqueue('season_box_scores', PAST_SEASON, 4);
    fake.inject({ kind: 'outage', times: 1 });

    await expect(run()).resolves.toStrictEqual(ok({ processed: 2, drained: true }));
    expect(calls).toStrictEqual(['games 2025-26', 'games 2024-25']);
    await expect(pastSeason()).resolves.toMatchObject({
      units: [
        { kind: 'season_games', season: PAST_SEASON, priority: 4, waitReason: 'outage' },
        {
          kind: 'season_box_scores',
          season: PAST_SEASON,
          nextAttemptAt: new Date(NOW + RETRY_INTERVAL_MS),
        },
      ],
      versions: [],
      linesOfP01: 0,
      historyStored: [],
    });
    clock.advance(RETRY_INTERVAL_MS);

    await expect(run()).resolves.toStrictEqual(ok({ processed: 2, drained: true }));
    await expect(pastSeason()).resolves.toStrictEqual(PAST_SEASON_STORED);
  });

  it('[STA-37] [CA-STA-12] [CL-STA-15] closes the outage incident and makes due the units that waited after it when the source answers a file whose rows are refused', async () => {
    await insertPlayer(db, { source: 'p01' });
    await failUntilIncident();
    const incidentBefore = await openIncidents();
    // The games of the player file's season wait for the source's quota, which its request
    // keeps (STA-36, STA-39), so that no other answer of the run records the recovery.
    await enqueue('season_games', COMING_SEASON, 3);
    await db
      .update(fetchQueueItems)
      .set({ waitReason: 'quota', nextAttemptAt: new Date(FAR) })
      .where(eq(fetchQueueItems.season, COMING_SEASON));
    await loaded.queue.enqueue(db, { kind: 'player_records', isManualRefetch: false, priority: 2 });

    // The player file names teams that no stored games give: it is refused, and the past
    // season's games, due again, are read in the same run.
    await expect(run()).resolves.toStrictEqual(ok({ processed: 2, drained: true }));
    expect(incidentBefore).toStrictEqual(['stats_source_unavailable/not_answering']);
    await expect(openIncidents()).resolves.toStrictEqual([]);
    expect(calls.slice(OUTAGE_ATTEMPT_HOURS.length)).toStrictEqual(['records', 'games 2024-25']);
    await expect(units()).resolves.toMatchObject([
      { kind: 'season_games', season: COMING_SEASON, priority: 2, nextAttemptAt: new Date(FAR) },
      {
        kind: 'player_records',
        season: null,
        priority: 2,
        nextAttemptAt: new Date(INCIDENT_AT + RETRY_INTERVAL_MS),
        leaseExpiresAt: null,
      },
    ]);
  });

  it('[STA-37] [CA-STA-12] [CL-STA-15] closes the outage incident and makes due the units that waited after it when the source answers a file that a hook then refuses', async () => {
    await insertPlayer(db, { source: 'p01' });
    await failUntilIncident();
    await enqueue('season_games', COMING_SEASON, 3);
    const refusing: FetchQueueHooks<string> = {
      ...hooks,
      onCasesChanged: async () => {
        await Promise.resolve();
        return err('the hook refused the games');
      },
    };

    await expect(loaded.queue.processFetchQueue(context(), refusing)).resolves.toStrictEqual(
      err('the hook refused the games'),
    );
    await expect(openIncidents()).resolves.toStrictEqual([]);
    await expect(units()).resolves.toMatchObject([
      {
        kind: 'season_games',
        season: PAST_SEASON,
        attempts: 0,
        waitReason: null,
        failingSince: null,
        nextAttemptAt: new Date(INCIDENT_AT),
      },
      { kind: 'season_games', season: COMING_SEASON, nextAttemptAt: new Date(INCIDENT_AT) },
    ]);
  });

  it('[CL-STA-15] [STA-39] [STA-08] drops the box scores of a past season whose schedule the source does not publish, after one read of that schedule and none of their file, and keeps every other unit', async () => {
    await followWithTeams();
    fake.inject({ kind: 'not_published', resource: 'season_games', season: PAST_SEASON });
    await enqueue('season_box_scores', PAST_SEASON, 3);
    await enqueue('season_players', PAST_SEASON, 4);
    await enqueue('season_box_scores', LAST_SEASON, 4);

    await expect(run()).resolves.toStrictEqual(ok({ processed: 4, drained: true }));
    await expect(units()).resolves.toStrictEqual([]);
    clock.advance(RETRY_INTERVAL_MS);
    await expect(run()).resolves.toStrictEqual(ok({ processed: 0, drained: true }));
    expect(calls).toStrictEqual([
      'games 2025-26',
      'games 2024-25',
      'box_scores 2025-26',
      'directory 2025-26',
      'directory 2024-25',
    ]);
  });

  it("[CL-STA-15] [CL-STA-30] [STA-08] keeps a season's box scores when its schedule, once stored, is no longer published or is missing past its due date, and when another of its files is not published", async () => {
    await insertPlayer(db, { source: 'p01' });
    const pastLines = { kind: 'season_box_scores', season: PAST_SEASON, priority: 4 };
    // The past season's directory, which its box-score file also gives, is not published.
    fake.inject({ kind: 'not_published', resource: 'season_players', season: PAST_SEASON });
    await enqueue('season_players', PAST_SEASON, 3);
    await enqueue('season_box_scores', PAST_SEASON, 4);
    await run();
    const afterDirectory = await unitScopes();
    fake.inject({ kind: 'not_published', resource: 'season_games', season: PAST_SEASON });
    await enqueue('season_games', PAST_SEASON, 3);
    await run();
    const afterPublishedOnce = await unitScopes();
    fake.inject({ kind: 'not_published', resource: 'season_games', season: COMING_SEASON });
    await enqueue('season_games', COMING_SEASON, 3);
    await enqueue('season_box_scores', COMING_SEASON, 3);

    await expect(run()).resolves.toStrictEqual(ok({ processed: 2, drained: true }));
    expect(afterDirectory).toStrictEqual([pastLines]);
    expect(afterPublishedOnce).toStrictEqual([pastLines]);
    await expect(unitScopes()).resolves.toStrictEqual([
      pastLines,
      { kind: 'season_games', season: COMING_SEASON, priority: 3 },
      { kind: 'season_box_scores', season: COMING_SEASON, priority: 3 },
    ]);
  });
});
