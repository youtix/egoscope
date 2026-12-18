import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  boxScores,
  createTestDatabase,
  fetchQueueItems,
  statsSourceMappings,
  statsSourceVersions,
  taskRuns,
} from '@/lib/db';
import { setParam } from '@/lib/params';
import { withQuota } from '@/lib/quotas';
import { ok } from '@/lib/result';
import { createFakeStatsSource } from '@/lib/stats-source';
import { DATABASE_TEST_TIMEOUT_MS, insertPlayer, leaguePlayerId } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { changeMapping, confirmMapping } from './mapping';

import type { FetchNeed } from './fetch-queue';
import type { FetchQueueHooks } from './types';
import type { Database } from '@/lib/db';
import type {
  CallContext,
  FakeStatsSource,
  PlayersRequest,
  SeasonRequest,
  StatsSource,
} from '@/lib/stats-source';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// The default retry interval of the statistics source (STA-36).
const RETRY_INTERVAL_MS = 4 * HOUR;
// The budget of a run on a clock that moves a second at each reading: 600 readings.
const TICKING_RUN_MS = 10 * MINUTE;
// Of the 25 requests a day: levels 3 to 5 may use 22.5 (STA-39), so 22 leave only the reserve.
const USED_BEFORE_THE_RESERVE = 22;
const NOW = toEpochMs(Date.UTC(2026, 10, 25, 9));
// The run of the statistics fetch that reads the queue, started when it was due.
const RUNNING = {
  trigger: 'scheduled',
  dueAt: new Date(NOW),
  startedAt: new Date(NOW),
  passId: '5b0e2c4d-8a17-4f36-9c21-3d7e6a9f0b58',
} as const;
const NEXT_UTC_DAY = toEpochMs(Date.UTC(2026, 10, 26));
const FAR = toEpochMs(NOW + 3 * DAY);
// The level-3 directory of the quota tests, deferred to the quota's renewal (STA-39).
const DEFERRED_FOR_QUOTA = {
  kind: 'season_players',
  waitReason: 'quota',
  nextAttemptAt: new Date(NEXT_UTC_DAY),
  leaseExpiresAt: null,
};
// The wake plan a pass left: only the purge is due, three days later.
const PLAN = { computedAt: NOW, entries: [{ task: 'purge', dueAt: FAR }], probes: [] } as const;
const SOURCE = 'sportsdataverse_espn';
const P01 = leaguePlayerId('p01');
const P02 = leaguePlayerId('p02');
const P03 = leaguePlayerId('p03');
// What a refused call costs: one request, no file read.
const REFUSED_CALL = { httpRequests: 1, bytesReceived: 0, fileRequests: 0 };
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
const byCodeUnits = (left: string, right: string): number => (left < right ? -1 : 1);

/** One read that the source was asked: its operation, request and call context. */
type Call = Readonly<{
  operation: string;
  request: SeasonRequest & Partial<Pick<PlayersRequest, 'players'>>;
  ctx: CallContext;
}>;

// Checks of a run's signal, far more than any run of these tests makes: a run that spins on
// the fixed clock without a read, such as one that keeps a unit with nothing to read again and
// again, fails then, since no timer, the test's time limit included, fires while
// it spins.
const MAX_SIGNAL_CHECKS = 500;
/** A run's signal, which fails the run once checked more than `MAX_SIGNAL_CHECKS` times. */
const spinGuard = (checks = Array.from({ length: MAX_SIGNAL_CHECKS }, () => false).values()) =>
  Object.defineProperty(new AbortController().signal, 'aborted', {
    get: () => checks.next().value ?? expect.unreachable('the run spun'),
  });

// More reads than any test asks for: a run that reads again and again, such as one that
// leases a waiting unit, then fails at once instead of spinning until the test times out.
const MAX_CALLS = 50;

/** The fake, every read it is asked recorded in `calls`, at most `MAX_CALLS`. */
function recorded(fake: StatsSource, calls: Call[]): StatsSource {
  const note = (call: Call): void => {
    calls.push(call);
    if (calls.length > MAX_CALLS) {
      throw new Error(`The run asked the source more than ${String(MAX_CALLS)} times.`);
    }
  };
  return {
    ...fake,
    getSeasonGames: async (ctx, request) => {
      note({ operation: 'games', request, ctx });
      return fake.getSeasonGames(ctx, request);
    },
    getSeasonBoxScores: async (ctx, request) => {
      note({ operation: 'box_scores', request, ctx });
      return fake.getSeasonBoxScores(ctx, request);
    },
    getSeasonPlayers: async (ctx, request) => {
      note({ operation: 'directory', request, ctx });
      return fake.getSeasonPlayers(ctx, request);
    },
    getPlayerRecords: async (ctx, request) => {
      note({ operation: 'records', request, ctx });
      return fake.getPlayerRecords(ctx, request);
    },
  };
}

/** What a call asked, without its context. */
const asked = ({ operation, request }: Call) => ({ operation, ...request });

/** The fetch queue and the wake plan, over a fresh fake of the runtime cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_fetch_read');
  return { queue: await import('./fetch-queue'), wakePlan: await import('@/lib/wake-plan') };
}

describe('the reads of the fetch queue', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let clock: ReturnType<typeof fixedClock>;
  let fake: FakeStatsSource;
  let calls: Call[];
  let queue: Awaited<ReturnType<typeof load>>['queue'];
  let wakePlan: Awaited<ReturnType<typeof load>>['wakePlan'];
  let taskRunId: number;

  beforeEach(async () => {
    vi.stubGlobal(PROCESS_FAKE, undefined);
    clock = fixedClock(NOW);
    onTestFinished(installFakeClock(clock));
    ({ queue, wakePlan } = await load());
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    fake = createFakeStatsSource();
    calls = [];
    const runs = await db
      .insert(taskRuns)
      .values({ taskKey: 'statistics-fetch', ...RUNNING })
      .returning({ id: taskRuns.id });
    taskRunId = runs[0]?.id ?? 0;
  }, DATABASE_TEST_TIMEOUT_MS);

  const run = async (
    source: StatsSource = recorded(fake, calls),
    deadline = toEpochMs(clock.now() + DAY),
    signal = spinGuard(),
  ) => queue.processFetchQueue({ db, source, deadline, signal, taskRunId }, QUIET);
  const planEntries = async () => {
    const reading = await wakePlan.readPlan(clock.now());
    return reading.ok ? reading.plan.entries : reading.error;
  };
  /** A level of STA-40. */
  type Level = FetchNeed['priority'];
  type SeasonKind = 'season_players' | 'season_box_scores';
  const games = async (season: string, isManualRefetch = false, priority: Level = 2) =>
    queue.enqueue(db, { kind: 'season_games', season, isManualRefetch, priority });
  const seasonUnit = async (kind: SeasonKind, season: string, priority: Level) =>
    queue.enqueue(db, { kind, season, isManualRefetch: false, priority });
  const lastSeasonBoxScores = async () => seasonUnit('season_box_scores', '2025-26', 3);
  const records = async () =>
    queue.enqueue(db, { kind: 'player_records', isManualRefetch: false, priority: 3 });
  const versions = async () =>
    db
      .select({
        resource: statsSourceVersions.resource,
        season: statsSourceVersions.season,
        version: statsSourceVersions.version,
        fetchedAt: statsSourceVersions.fetchedAt,
      })
      .from(statsSourceVersions)
      .orderBy(asc(statsSourceVersions.resource));
  const units = async () => db.select().from(fetchQueueItems).orderBy(asc(fetchQueueItems.id));
  const fileReadAt = async (playerId: string) =>
    db
      .select({ readAt: statsSourceMappings.playerFileReadAt })
      .from(statsSourceMappings)
      .where(eq(statsSourceMappings.playerId, playerId));
  /** Follows p03 under an identity that no file of the source lists. */
  const followUnlisted = async () => {
    await insertPlayer(db, { source: 'p03' });
    await db
      .update(statsSourceMappings)
      .set({ sourcePlayerRef: 'x99' })
      .where(eq(statsSourceMappings.playerId, P03));
  };

  it('[STA-42] sends the stored version, stores nothing of a "not modified" answer, and sends none for a manual refetch', async () => {
    await insertPlayer(db, { source: 'p01' });
    await games('2026-27');
    await run();
    const first = await versions();
    clock.advance(HOUR);
    await games('2026-27');
    await run();
    const unchanged = await versions();
    await games('2026-27', true);
    await run();

    expect(calls.map((call) => asked(call))).toStrictEqual([
      { operation: 'games', season: '2026-27', knownVersion: null },
      { operation: 'games', season: '2026-27', knownVersion: 'season_games 2026-27 r1' },
      { operation: 'games', season: '2026-27', knownVersion: null },
    ]);
    expect(first).toStrictEqual([
      {
        resource: 'season_games',
        season: '2026-27',
        version: 'season_games 2026-27 r1',
        fetchedAt: new Date(NOW),
      },
    ]);
    expect(unchanged).toStrictEqual(first);
    await expect(versions()).resolves.toMatchObject([{ fetchedAt: new Date(NOW + HOUR) }]);
    await expect(units()).resolves.toStrictEqual([]);
  });

  it('[STA-42] reads the box scores and the player file in full once a player is confirmed again after their versions were read, the files unchanged, and the schedule and the directory with their versions', async () => {
    await insertPlayer(db, { source: 'p01' });
    await insertPlayer(db, { source: 'p02' });
    await games('2025-26');
    await lastSeasonBoxScores();
    await records();
    await run();
    clock.advance(MINUTE);
    const confirmed = await db.transaction(async (tx) => {
      await changeMapping(tx, { playerId: P02 });
      return confirmMapping(tx, { playerId: P02, sourcePlayerRef: 'p02' });
    });
    calls.length = 0;
    await games('2025-26');
    await lastSeasonBoxScores();
    // Read before the box scores, which would read the directory again first.
    await seasonUnit('season_players', '2025-26', 2);
    await records();
    await run();
    const again = calls
      .splice(0)
      .map(({ operation, request }) => [operation, request.knownVersion]);
    clock.advance(MINUTE);
    await lastSeasonBoxScores();
    await records();
    await run();

    expect(confirmed.ok).toBe(true);
    expect(again).toStrictEqual([
      ['games', 'season_games 2025-26 r1'],
      ['directory', 'season_players 2025-26 r1'],
      ['box_scores', null],
      ['directory', null],
      ['records', null],
    ]);
    expect(calls.map(({ operation, request }) => [operation, request.knownVersion])).toStrictEqual([
      ['box_scores', 'season_box_scores 2025-26 r1'],
      ['directory', 'season_box_scores 2025-26 r1'],
      // The stored spans make 2025-26 the current season: the invented league never ends its Finals.
      ['records', 'player_records 2025-26 r1'],
    ]);
    await expect(units()).resolves.toStrictEqual([]);
  });

  it("[STA-42] reads a season's lines and directory in one call context with one version, as one download", async () => {
    await insertPlayer(db, { source: 'p01' });
    await games('2025-26');
    await lastSeasonBoxScores();
    await run();
    clock.advance(MINUTE);
    await lastSeasonBoxScores();
    await run();

    const [, firstLines, firstDirectory, lines, directory] = calls;
    expect(calls.map(({ operation }) => operation)).toStrictEqual([
      'games',
      'box_scores',
      'directory',
      'box_scores',
      'directory',
    ]);
    expect(firstDirectory?.ctx).toBe(firstLines?.ctx);
    expect(directory?.ctx).toBe(lines?.ctx);
    expect(lines?.ctx).not.toBe(firstLines?.ctx);
    expect([lines?.request.knownVersion, directory?.request.knownVersion]).toStrictEqual([
      'season_box_scores 2025-26 r1',
      'season_box_scores 2025-26 r1',
    ]);
  });

  it('[TRV-30] asks the player file again without the identities no file lists, and a run that takes the unit over resumes from its cursor', async () => {
    await insertPlayer(db, { source: 'p01' });
    // The current season's games give the teams that the player file names.
    await games('2026-27');
    await run();
    calls.length = 0;
    await followUnlisted();
    await records();
    // The source is unavailable at the second read of the player file, which leaves the unit waiting.
    let asks = 0;
    const failing: StatsSource = {
      ...fake,
      getPlayerRecords: async (ctx, request) => {
        asks += 1;
        return asks === 2
          ? { ok: false, error: { kind: 'unavailable' }, call: REFUSED_CALL }
          : fake.getPlayerRecords(ctx, request);
      },
    };

    await expect(run(recorded(failing, calls))).resolves.toStrictEqual(
      ok({ processed: 1, drained: true }),
    );
    await expect(units()).resolves.toMatchObject([
      { cursor: '["x99"]', waitReason: 'outage', nextAttemptAt: new Date(NOW + HOUR) },
    ]);
    clock.advance(HOUR);
    await run();

    expect(calls.map(({ request }) => request.players?.toSorted(byCodeUnits))).toStrictEqual([
      ['p01', 'x99'],
      ['p01'],
      ['p01'],
    ]);
    await expect(units()).resolves.toStrictEqual([]);
    await expect(fileReadAt(P01)).resolves.toStrictEqual([{ readAt: new Date(NOW + HOUR) }]);
  });

  it("[STA-36] [JOU-13] keeps a player file whose teams are not stored yet, reads its season's games first, and stores the file at its next attempt", async () => {
    await insertPlayer(db, { source: 'p01' });
    await records();

    await expect(run()).resolves.toStrictEqual(ok({ processed: 2, drained: true }));
    expect(calls.map(({ operation }) => operation)).toStrictEqual(['records', 'games']);
    await expect(units()).resolves.toMatchObject([
      {
        kind: 'player_records',
        leaseExpiresAt: null,
        nextAttemptAt: new Date(NOW + RETRY_INTERVAL_MS),
      },
    ]);
    clock.advance(RETRY_INTERVAL_MS);
    await run();
    await expect(fileReadAt(P01)).resolves.toStrictEqual([
      { readAt: new Date(NOW + RETRY_INTERVAL_MS) },
    ]);
    await expect(units()).resolves.toStrictEqual([]);
  });

  it('[CL-STA-27] reads nothing for a requested player whose record the answer does not hold, and applies the others', async () => {
    await insertPlayer(db, { source: 'p01' });
    await insertPlayer(db, { source: 'p02' });
    await games('2026-27');
    await run();
    await records();
    const withoutP02: StatsSource = {
      ...fake,
      getPlayerRecords: async (ctx, request) => {
        const outcome = await fake.getPlayerRecords(ctx, request);
        if (!outcome.ok || outcome.value.kind === 'not_modified') {
          return outcome;
        }
        const data = outcome.value.data.filter((record) => record.player !== 'p02');
        return { ...outcome, value: { ...outcome.value, data } };
      },
    };

    await expect(run(withoutP02)).resolves.toStrictEqual(ok({ processed: 1, drained: true }));
    await expect(fileReadAt(P01)).resolves.toStrictEqual([{ readAt: new Date(NOW) }]);
    await expect(fileReadAt(P02)).resolves.toStrictEqual([{ readAt: null }]);
    await expect(units()).resolves.toStrictEqual([]);
  });

  it('[TRV-30] finishes a player-file unit with no player left to ask, its cursor written on it alone', async () => {
    // A unit due later, whose cursor the read of the player file leaves alone.
    await games('2024-25');
    await db
      .update(fetchQueueItems)
      .set({ nextAttemptAt: new Date(FAR) })
      .where(eq(fetchQueueItems.season, '2024-25'));
    await records();
    await run();
    await followUnlisted();
    await records();
    const signal = new AbortController().signal;
    await run(recorded(fake, calls), FAR, signal);

    // The call asked x99 alone, with the run's signal and deadline.
    expect(
      calls.map(({ request, ctx }) => [request.players, ctx.signal === signal, ctx.deadline]),
    ).toStrictEqual([[['x99'], true, FAR]]);
    await expect(units()).resolves.toMatchObject([{ kind: 'season_games', cursor: null }]);
    await expect(versions()).resolves.toStrictEqual([]);
  });

  it('[CL-STA-15] stores none of the lines of a season whose directory cannot be read with them', async () => {
    await insertPlayer(db, { source: 'p01' });
    fake.inject({ kind: 'schema_changed', resource: 'season_players', season: '2025-26' });
    await games('2025-26');
    await lastSeasonBoxScores();

    await expect(run()).resolves.toStrictEqual(ok({ processed: 2, drained: true }));
    await expect(db.select().from(boxScores)).resolves.toStrictEqual([]);
    await expect(versions()).resolves.toMatchObject([{ resource: 'season_games' }]);
    await expect(units()).resolves.toMatchObject([
      { kind: 'season_box_scores', schemaChangedAt: new Date(NOW), leaseExpiresAt: null },
    ]);
  });

  it('[STA-42] sends the box scores of every followed player, the second one included', async () => {
    await insertPlayer(db, { source: 'p01' });
    await insertPlayer(db, { source: 'p02' });
    await games('2025-26');
    await lastSeasonBoxScores();
    await run();

    const [, lines] = calls;
    expect(lines?.request.players?.toSorted(byCodeUnits)).toStrictEqual(['p01', 'p02']);
    await expect(
      db
        .selectDistinct({ playerId: boxScores.playerId })
        .from(boxScores)
        .where(eq(boxScores.statsSource, SOURCE))
        .orderBy(asc(boxScores.playerId)),
    ).resolves.toStrictEqual([P01, P02].toSorted(byCodeUnits).map((playerId) => ({ playerId })));
  });

  it('[STA-40] keeps a unit whose scope is requested again while it is read, and reads it again', async () => {
    await insertPlayer(db, { source: 'p01' });
    await games('2025-26');
    await run();
    await lastSeasonBoxScores();
    let asks = 0;
    const requestedMeanwhile: StatsSource = {
      ...fake,
      getSeasonBoxScores: async (ctx, request) => {
        asks += 1;
        if (asks === 1) {
          clock.advance(MINUTE);
          await lastSeasonBoxScores();
        }
        return fake.getSeasonBoxScores(ctx, request);
      },
    };

    await expect(run(requestedMeanwhile)).resolves.toStrictEqual(
      ok({ processed: 2, drained: true }),
    );
    expect(asks).toBe(2);
    await expect(units()).resolves.toStrictEqual([]);
  });

  it('[TRV-30] [CL-STA-27] pulls the wake plan to a player-file unit left with no player to ask, kept for a player mapped while it was read', async () => {
    await followUnlisted();
    await records();
    await wakePlan.writePlan(PLAN);
    const mappedMeanwhile: StatsSource = {
      ...fake,
      getPlayerRecords: async (ctx, request) => {
        clock.advance(MINUTE);
        await insertPlayer(db, { source: 'p01' });
        return fake.getPlayerRecords(ctx, request);
      },
    };

    await expect(run(mappedMeanwhile, toEpochMs(NOW + MINUTE))).resolves.toStrictEqual(
      ok({ processed: 1, drained: false }),
    );
    await expect(units()).resolves.toMatchObject([
      { kind: 'player_records', nextAttemptAt: new Date(NOW + MINUTE), leaseExpiresAt: null },
    ]);
    await expect(planEntries()).resolves.toStrictEqual([
      { task: 'purge', dueAt: FAR },
      { task: 'statistics-fetch', dueAt: NOW + MINUTE },
    ]);
  });

  /**
   * Sets the day's quota of the source at 25 requests, of which levels 3 to 5 may use 22.5 (STA-39),
   * then uses 22, so that only the reserve remains (CA-STA-13): a level-1 unit and a level-2 unit
   * can each be read through it alone, while the one request of a level-3 unit would go over the
   * 22.5. The level-3 unit is always queued, the level-1 and level-2 units only when asked.
   */
  const hasUsedAllButTheReserve = async (hasReservedLevels: boolean) => {
    const entered = await db.transaction(async (tx) =>
      setParam(tx, { key: 'quotas.statsSource.requestsPerDay', value: 25, expectedVersion: 0 }),
    );
    const call = { deadline: FAR, signal: new AbortController().signal };
    for (let used = 0; used < USED_BEFORE_THE_RESERVE; used += 1) {
      await withQuota(
        db,
        { service: 'statsSource', estimate: { requests: 1 }, priority: false },
        async () => fake.getSeasonGames(call, { season: '2024-25', knownVersion: null }),
      );
    }
    // Level 3, the first one past the reserve.
    await seasonUnit('season_players', '2024-25', 3);
    if (hasReservedLevels) {
      // Level 1, read through the reserve before the level-2 schedule.
      await games('2025-26', false, 1);
      await games('2026-27');
    }
    await wakePlan.writePlan(PLAN);
    return entered.ok;
  };
  /**
   * Runs the queue within ten minutes on a clock that moves a second at each reading, so that a
   * run leasing a deferred unit again and again ends, and fails, instead of spinning.
   */
  const runOnATickingClock = async () => {
    const restore = installFakeClock({
      now: () => {
        clock.advance(SECOND);
        return clock.now();
      },
    });
    const outcome = await run(recorded(fake, calls), toEpochMs(clock.now() + TICKING_RUN_MS));
    restore();
    return outcome;
  };

  it('[STA-39] [CA-STA-13] keeps the reserve of the quota for levels 1 and 2, a unit of another level deferred to its renewal', async () => {
    const isEntered = await hasUsedAllButTheReserve(true);

    await expect(runOnATickingClock()).resolves.toStrictEqual(ok({ processed: 3, drained: true }));
    expect([
      isEntered,
      ...calls.map(({ operation, request }) => `${operation} ${request.season}`),
    ]).toStrictEqual([true, 'games 2025-26', 'games 2026-27']);
    await expect(units()).resolves.toMatchObject([DEFERRED_FOR_QUOTA]);
    await expect(planEntries()).resolves.toStrictEqual([
      { task: 'purge', dueAt: FAR },
      { task: 'statistics-fetch', dueAt: NEXT_UTC_DAY },
    ]);
  });

  it('[STA-39] counts each read of a unit as one request, a level-3 unit deferred when its request would pass the share of levels 3 to 5', async () => {
    const isEntered = await hasUsedAllButTheReserve(false);

    await expect(runOnATickingClock()).resolves.toStrictEqual(ok({ processed: 1, drained: true }));
    expect([isEntered, ...calls]).toStrictEqual([true]);
    await expect(units()).resolves.toMatchObject([DEFERRED_FOR_QUOTA]);
  });

  it('[STA-39] [CA-STA-13] reads a unit deferred for quota once the quota renews, never losing it', async () => {
    await hasUsedAllButTheReserve(true);
    await runOnATickingClock();
    clock.advance(NEXT_UTC_DAY - clock.now() + MINUTE);

    await expect(run()).resolves.toStrictEqual(ok({ processed: 1, drained: true }));
    expect(calls.map((call) => asked(call)).at(-1)).toStrictEqual({
      operation: 'directory',
      season: '2024-25',
      knownVersion: null,
    });
    await expect(units()).resolves.toStrictEqual([]);
  });
});
