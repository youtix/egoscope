import { and, asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  boxScores,
  createTestDatabase,
  fetchQueueItems,
  games,
  playerDirectoryEntries,
  seasons,
  statsSourceVersions,
  taskRuns,
} from '@/lib/db';
import { ok } from '@/lib/result';
import { createFakeStatsSource } from '@/lib/stats-source';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertLeagueSeason,
  insertPlayer,
  insertUnmappedPlayer,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import type { FetchQueueHooks } from './types';
import type { Database } from '@/lib/db';
import type { StatsSource } from '@/lib/stats-source';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const SECOND = 1000;
const MINUTE = 60 * SECOND;
// The budget of a run on a clock that moves a second at each reading: 600 readings.
const TICKING_RUN_MS = 10 * MINUTE;
const NOW = toEpochMs(Date.UTC(2026, 10, 25, 9));
// The run of the statistics fetch that reads the queue, started when it was due.
const RUNNING = {
  trigger: 'scheduled',
  dueAt: new Date(NOW),
  startedAt: new Date(NOW),
  passId: '5b0e2c4d-8a17-4f36-9c21-3d7e6a9f0b58',
} as const;
const SOURCE = 'sportsdataverse_espn' as const;
const P01 = leaguePlayerId('p01');
const P06 = leaguePlayerId('p06');
// Between the 2023-24 Finals and the first game of 2024-25, whose season the stored spans do
// not tell, 2023-24 being before the first covered season: 2023-24 or 2024-25.
const SUMMER_OF_2024 = toIsoDate('2024-08-01');
// A day of 2025-26, whose season the stored spans tell.
const DECEMBER_2025 = toIsoDate('2025-12-01');
const P08 = leaguePlayerId('p08');
// Between the 2024-25 Finals and the first game of 2025-26, whose season no stored span
// tells while no schedule is read: 2024-25 or 2025-26.
const SUMMER_OF_2025 = toIsoDate('2025-08-01');
const HOUR = 60 * MINUTE;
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
const NOT_CONFIGURED = { ok: false, error: { kind: 'not_configured' } };
/** The fake source, giving that player a did-not-play line for each game of 2025-26. */
function withoutAGamePlayed(player: string): StatsSource {
  const fake = createFakeStatsSource();
  return {
    ...fake,
    getSeasonBoxScores: async (ctx, request) => {
      const answer = await fake.getSeasonBoxScores(ctx, request);
      if (!answer.ok || answer.value.kind !== 'read' || request.season !== '2025-26') {
        return answer;
      }
      const data = answer.value.data.map((line) =>
        line.player === player ? { ...line, didNotPlay: true, playingTime: null } : line,
      );
      return { ...answer, value: { ...answer.value, data } };
    },
  };
}
/** A unit of `season` as a request at level 5 queues it. */
const level5 = (season: string, kind = 'season_box_scores') => ({
  kind,
  season,
  isManualRefetch: false,
  priority: 5,
});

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

/** The history requests and the fetch queue of a server configured by `variables`, over a fresh fake of the runtime cache. */
async function load(variables: Readonly<Record<string, string>> = {}) {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache,stats-source');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_history');
  for (const [name, value] of Object.entries(variables)) {
    vi.stubEnv(name, value);
  }
  return { history: await import('./history'), queue: await import('./fetch-queue') };
}

describe('the history requests', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let clock: ReturnType<typeof fixedClock>;
  let loaded: Awaited<ReturnType<typeof load>>;
  let taskRunId: number;

  beforeEach(async () => {
    vi.stubGlobal(PROCESS_FAKE, undefined);
    clock = fixedClock(NOW);
    onTestFinished(installFakeClock(clock));
    loaded = await load();
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    const runs = await db
      .insert(taskRuns)
      .values({ taskKey: 'statistics-fetch', ...RUNNING })
      .returning({ id: taskRuns.id });
    taskRunId = runs[0]?.id ?? 0;
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Drains the queue on a clock that moves a second at each reading, so that a run that spins ends. */
  const run = async (source: StatsSource = createFakeStatsSource()) => {
    const restore = installFakeClock({
      now: () => {
        clock.advance(SECOND);
        return clock.now();
      },
    });
    const ctx = {
      db,
      source,
      deadline: toEpochMs(clock.now() + TICKING_RUN_MS),
      signal: new AbortController().signal,
      taskRunId,
    };
    const outcome = await loaded.queue.processFetchQueue(ctx, QUIET);
    restore();
    return outcome;
  };
  const units = async () =>
    db
      .select({
        kind: fetchQueueItems.kind,
        season: fetchQueueItems.season,
        isManualRefetch: fetchQueueItems.isManualRefetch,
        priority: fetchQueueItems.priority,
      })
      .from(fetchQueueItems)
      .orderBy(asc(fetchQueueItems.id));
  /** The installation read, queued and read: every covered season's games, teams and directory. */
  const install = async () => {
    await loaded.history.requestInstallationRead(db);
    await run();
  };
  const stored = async (
    season: string,
    resources: readonly ('season_games' | 'season_players')[],
  ) =>
    db.insert(statsSourceVersions).values(
      resources.map((resource) => ({
        statsSource: SOURCE,
        resource,
        season,
        version: 'v1',
        fetchedAt: new Date(NOW),
      })),
    );
  const history = async (playerId: string, days = [SUMMER_OF_2024]) =>
    loaded.history.requestHistory(db, { playerId, pendingCaseDays: days });
  it('[CL-STA-29] [STA-42] queues the games and the directory of every covered season once, newest first at level 5, and nothing once they are read', async () => {
    const queued = ['2026-27', '2025-26', '2024-25'].flatMap((season) => [
      level5(season, 'season_games'),
      level5(season, 'season_players'),
    ]);

    const first = await loaded.history.requestInstallationRead(db);
    const second = await loaded.history.requestInstallationRead(db);

    expect([first, second]).toStrictEqual([ok(NOW), ok(NOW)]);
    await expect(units()).resolves.toStrictEqual(queued);
    await expect(run()).resolves.toStrictEqual(ok({ processed: 6, drained: true }));
    await expect(loaded.history.requestInstallationRead(db)).resolves.toStrictEqual(ok(null));
    await expect(units()).resolves.toStrictEqual([]);
  });

  it('[CL-STA-29] [STA-36] gives the earliest next attempt of its units, a unit that waits keeping its own, in as many statements for three seasons as for one', async () => {
    await loaded.history.requestInstallationRead(db);
    // Every unit waits two hours after a setback, but the games of 2025-26, one hour.
    await db
      .update(fetchQueueItems)
      .set({ nextAttemptAt: new Date(NOW + 2 * HOUR) })
      .where(eq(fetchQueueItems.isManualRefetch, false));
    await db
      .update(fetchQueueItems)
      .set({ nextAttemptAt: new Date(NOW + HOUR) })
      .where(and(eq(fetchQueueItems.season, '2025-26'), eq(fetchQueueItems.kind, 'season_games')));
    const statements: string[] = [];
    recordStatements(db, statements);

    await expect(loaded.history.requestInstallationRead(db)).resolves.toStrictEqual(ok(NOW + HOUR));
    const forThreeSeasons = statements.length;
    // Only 2024-25 left to read, its units gone, so that its new units are due now.
    await stored('2026-27', ['season_games', 'season_players']);
    await stored('2025-26', ['season_games', 'season_players']);
    await db.delete(fetchQueueItems).where(eq(fetchQueueItems.season, '2024-25'));
    statements.length = 0;
    await expect(loaded.history.requestInstallationRead(db)).resolves.toStrictEqual(ok(NOW));
    expect(statements).toHaveLength(forThreeSeasons);
  });

  it('[CL-STA-29] [CL-STA-30] [STA-42] queues the files not stored of the seasons whose two files are not both stored, never a stored one, and is finished once every season before the current one is read', async () => {
    await stored('2024-25', ['season_games', 'season_players']);
    await stored('2025-26', ['season_games']);

    const queued = [
      level5('2026-27', 'season_games'),
      level5('2026-27', 'season_players'),
      level5('2025-26', 'season_players'),
    ];

    await expect(loaded.history.requestInstallationRead(db)).resolves.toStrictEqual(ok(NOW));
    await expect(units()).resolves.toStrictEqual(queued);
    await stored('2025-26', ['season_players']);
    await expect(loaded.history.requestInstallationRead(db)).resolves.toStrictEqual(ok(null));
    await expect(units()).resolves.toStrictEqual(queued);
  });

  it('[STA-42] [IMP-34] [CL-STA-22] requests each covered season of a career at level 5, those of his pending historical cases at level 4, raising the unit already queued', async () => {
    await install();
    await insertPlayer(db, { source: 'p01' });
    // A directory of 2023-24, before the first covered season, which no read stores.
    await db.insert(seasons).values({ season: '2023-24', statsSource: SOURCE });
    await db.insert(playerDirectoryEntries).values({
      statsSource: SOURCE,
      season: '2023-24',
      sourcePlayerRef: 'p01',
      displayName: 'Ansel Varga',
      searchNames: ['ansel varga'],
      fetchedAt: new Date(NOW),
    });

    await expect(history(P01, [])).resolves.toStrictEqual(
      ok([
        { season: '2026-27', priority: 5 },
        { season: '2025-26', priority: 5 },
        { season: '2024-25', priority: 5 },
      ]),
    );
    await expect(history(P01, [SUMMER_OF_2024, DECEMBER_2025])).resolves.toStrictEqual(
      ok([
        { season: '2026-27', priority: 5 },
        { season: '2025-26', priority: 4 },
        { season: '2024-25', priority: 4 },
      ]),
    );
    await expect(units()).resolves.toStrictEqual([
      level5('2026-27'),
      { ...level5('2025-26'), priority: 4 },
      { ...level5('2024-25'), priority: 4 },
    ]);
  });

  it('[IMP-34] [STA-42] requests at level 4 both candidate seasons of a case day whose season no stored span tells', async () => {
    await insertPlayer(db, { source: 'p01' });
    for (const season of ['2024-25', '2025-26']) {
      await db.insert(seasons).values({ season, statsSource: SOURCE });
      await db.insert(playerDirectoryEntries).values({
        statsSource: SOURCE,
        season,
        sourcePlayerRef: 'p01',
        displayName: 'Ansel Varga',
        searchNames: ['ansel varga'],
        fetchedAt: new Date(NOW),
      });
    }

    await expect(history(P01, [SUMMER_OF_2025])).resolves.toStrictEqual(
      ok([
        { season: '2025-26', priority: 4 },
        { season: '2024-25', priority: 4 },
      ]),
    );
    await expect(units()).resolves.toStrictEqual([
      { ...level5('2025-26'), priority: 4 },
      { ...level5('2024-25'), priority: 4 },
    ]);
  });

  it('[STA-42] requests a career of three seasons in as many statements as one of two', async () => {
    await install();
    await insertPlayer(db, { source: 'p01' });
    await insertPlayer(db, { source: 'p08' });
    const statements: string[] = [];
    recordStatements(db, statements);

    await expect(history(P08)).resolves.toStrictEqual(
      ok([
        { season: '2026-27', priority: 5 },
        { season: '2025-26', priority: 5 },
      ]),
    );
    const forTwoSeasons = statements.length;
    statements.length = 0;
    await expect(history(P01)).resolves.toStrictEqual(
      ok([
        { season: '2026-27', priority: 5 },
        { season: '2025-26', priority: 5 },
        { season: '2024-25', priority: 4 },
      ]),
    );
    expect(statements).toHaveLength(forTwoSeasons);
  });

  it('[CA-STA-18] [STA-42] requests no season again once his lines of it are stored, his history then complete', async () => {
    await install();
    await insertPlayer(db, { source: 'p01' });
    await history(P01);
    await expect(loaded.history.seasonsComplete(db, P01)).resolves.toStrictEqual(ok(false));
    await run();

    await expect(loaded.history.seasonsComplete(db, P01)).resolves.toStrictEqual(ok(true));
    await expect(history(P01)).resolves.toStrictEqual(ok([]));
    await expect(run()).resolves.toStrictEqual(ok({ processed: 0, drained: true }));
    // Mapped after the read, p08 has no line of the seasons that p01's lines fill.
    await insertPlayer(db, { source: 'p08' });
    await expect(history(P08, [])).resolves.toStrictEqual(
      ok([
        { season: '2026-27', priority: 5 },
        { season: '2025-26', priority: 5 },
      ]),
    );
  });

  it('[CL-STA-25] [STA-42] counts a season stored once his lines of it hold data, and complete while no unit of it is pending', async () => {
    await install();
    await insertPlayer(db, { source: 'p06' });
    const [game] = await db
      .select({ id: games.id })
      .from(games)
      .where(eq(games.season, '2024-25'))
      .limit(1);
    // The placeholder of an unavailable sheet, which holds no data.
    await db.insert(boxScores).values({
      playerId: P06,
      gameId: game?.id ?? 0,
      statsSource: SOURCE,
      sourcePlayerRef: 'p06',
      status: 'unavailable',
      hasRoundedMinutes: false,
      fetchedAt: new Date(NOW),
    });

    await expect(loaded.history.seasonsComplete(db, P06)).resolves.toStrictEqual(ok(false));
    await expect(history(P06, [])).resolves.toStrictEqual(ok([{ season: '2024-25', priority: 5 }]));
    await run();
    await expect(loaded.history.seasonsComplete(db, P06)).resolves.toStrictEqual(ok(true));
    const unit = { kind: 'season_games', isManualRefetch: false, priority: 5 } as const;
    // A unit of another season leaves his history complete; one of his season does not.
    await loaded.queue.enqueue(db, { ...unit, season: '2025-26' });
    const otherPending = await loaded.history.seasonsComplete(db, P06);
    await loaded.queue.enqueue(db, { ...unit, season: '2024-25' });
    expect([otherPending, await loaded.history.seasonsComplete(db, P06)]).toStrictEqual([
      ok(true),
      ok(false),
    ]);
  });

  it('[STA-41] [STA-42] [CA-STA-18] counts a season without a game played as read, its history then complete and not requested again', async () => {
    await install();
    await insertPlayer(db, { source: 'p01' });
    await history(P01, []);

    await expect(run(withoutAGamePlayed('p01'))).resolves.toStrictEqual(
      ok({ processed: 3, drained: true }),
    );
    // Their one row of 2025-26: the placeholder of the game whose sheet the source lacks.
    const lines = await db
      .select({ status: boxScores.status })
      .from(boxScores)
      .innerJoin(games, eq(games.id, boxScores.gameId))
      .where(and(eq(boxScores.playerId, P01), eq(games.season, '2025-26')));
    const listedIn = await db
      .select({ season: playerDirectoryEntries.season })
      .from(playerDirectoryEntries)
      .where(
        and(
          eq(playerDirectoryEntries.sourcePlayerRef, 'p01'),
          eq(playerDirectoryEntries.season, '2025-26'),
        ),
      );
    expect([lines, listedIn]).toStrictEqual([[{ status: 'unavailable' }], [{ season: '2025-26' }]]);
    await expect(loaded.history.seasonsComplete(db, P01)).resolves.toStrictEqual(ok(true));
    await expect(history(P01, [])).resolves.toStrictEqual(ok([]));
    await expect(units()).resolves.toStrictEqual([]);
  });

  /** The one season, 2025-26, where the directory lists p01, mapped at `NOW`, with no line of it. */
  const listedOnce = async () => {
    await insertPlayer(db, { source: 'p01' });
    await db.insert(seasons).values({ season: '2025-26', statsSource: SOURCE });
    await db.insert(playerDirectoryEntries).values({
      statsSource: SOURCE,
      season: '2025-26',
      sourcePlayerRef: 'p01',
      displayName: 'Ansel Varga',
      searchNames: ['ansel varga'],
      fetchedAt: new Date(NOW),
    });
  };

  it.each([
    {
      title: 'its box scores read at the instant of the mapping',
      resource: 'season_box_scores' as const,
      season: '2025-26',
      fetchedAt: NOW,
      isComplete: true,
    },
    {
      title: 'its box scores read one millisecond before the mapping',
      resource: 'season_box_scores' as const,
      season: '2025-26',
      fetchedAt: NOW - 1,
      isComplete: false,
    },
    {
      title: 'its directory alone read',
      resource: 'season_players' as const,
      season: '2025-26',
      fetchedAt: NOW,
      isComplete: false,
    },
    {
      title: 'the box scores of another season read',
      resource: 'season_box_scores' as const,
      season: '2024-25',
      fetchedAt: NOW,
      isComplete: false,
    },
  ])(
    '[STA-41] [STA-42] [CA-STA-18] counts a listed season without a line as read once its box scores were read since the mapping: $title',
    async ({ resource, season, fetchedAt, isComplete }) => {
      await listedOnce();
      await db.insert(statsSourceVersions).values({
        statsSource: SOURCE,
        resource,
        season,
        version: 'v1',
        fetchedAt: new Date(fetchedAt),
      });

      await expect(loaded.history.seasonsComplete(db, P01)).resolves.toStrictEqual(ok(isComplete));
      await expect(history(P01, [])).resolves.toStrictEqual(
        ok(isComplete ? [] : [{ season: '2025-26', priority: 5 }]),
      );
    },
  );

  it('[STA-41] counts a season read without a game played as incomplete while a unit of it is pending', async () => {
    await listedOnce();
    await db.insert(statsSourceVersions).values({
      statsSource: SOURCE,
      resource: 'season_box_scores',
      season: '2025-26',
      version: 'v1',
      fetchedAt: new Date(NOW),
    });
    await loaded.queue.enqueue(db, {
      kind: 'season_box_scores',
      season: '2025-26',
      isManualRefetch: false,
      priority: 5,
    });

    await expect(loaded.history.seasonsComplete(db, P01)).resolves.toStrictEqual(ok(false));
  });

  it('[STA-42] [CL-STA-25] requests no season whose lines of the player hold data, its box scores never recorded as read', async () => {
    await listedOnce();
    await insertLeagueSeason(db, '2025-26');
    await insertBoxScores(db, { playerId: P01, source: 'p01', season: '2025-26' });

    await expect(history(P01, [])).resolves.toStrictEqual(ok([]));
  });

  it('[STA-03] requests nothing for a player whose mapping is not established, whose history is then complete', async () => {
    await install();
    const player = await insertUnmappedPlayer(db, { displayName: 'Orrin Tamsby' });

    await expect(history(player.id)).resolves.toStrictEqual(ok([]));
    await expect(loaded.history.seasonsComplete(db, player.id)).resolves.toStrictEqual(ok(true));
    await expect(units()).resolves.toStrictEqual([]);
  });

  it('answers that the statistics source is not configured, queueing nothing', async () => {
    const broken = await load({ LOG_LEVEL: 'INFO' });
    await insertPlayer(db, { source: 'p01' });

    await expect(broken.history.requestInstallationRead(db)).resolves.toStrictEqual(NOT_CONFIGURED);
    await expect(
      broken.history.requestHistory(db, { playerId: P01, pendingCaseDays: [] }),
    ).resolves.toStrictEqual(NOT_CONFIGURED);
    await expect(broken.history.seasonsComplete(db, P01)).resolves.toStrictEqual(NOT_CONFIGURED);
    await expect(units()).resolves.toStrictEqual([]);
  });
});
