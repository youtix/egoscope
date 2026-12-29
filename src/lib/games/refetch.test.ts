import { and, asc, eq, getTableColumns, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  boxScores,
  createTestDatabase,
  fetchQueueItems,
  games,
  journalEntries,
  statCorrections,
  taskRuns,
} from '@/lib/db';
import { periodUse } from '@/lib/quotas';
import { err, ok } from '@/lib/result';
import { createFakeStatsSource } from '@/lib/stats-source';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertPlayer,
  insertUnmappedPlayer,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { FetchQueueHooks } from './types';
import type { Database } from '@/lib/db';
import type { FakeStatsSource, SeasonRequest, StatsSource } from '@/lib/stats-source';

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
const P01 = leaguePlayerId('p01');
const P08 = leaguePlayerId('p08');
// An identifier that no stored game has.
const GONE_GAME = 999_999;
const HOUR = 60 * MINUTE;
// A season refetch reads the games file, then the box scores with the directory: three files.
const SEASON_REFETCH_REQUESTS = 3;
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

/** The two units of a manual refetch of `season` at level 5: its games, then its box scores. */
const refetched = (season: string) =>
  (['season_games', 'season_box_scores'] as const).map((kind) => ({
    kind,
    season,
    gameId: null,
    isManualRefetch: true,
    priority: 5,
  }));

/** The entry of one request of the owner, whole: it names no game, season or player (TRV-41). */
const REQUESTED = {
  category: 'user_action',
  level: 'info',
  messageKey: 'statistics_refetch_requested',
  messageParams: {},
  playerId: null,
  playerEventId: null,
  eventTypeId: null,
  backtestRequestId: null,
  importId: null,
  caseId: null,
  incidentId: null,
  taskRunId: null,
  lot2ObjectKind: null,
  lot2ObjectId: null,
};

/** One season read that the source was asked: its operation, season and the version it was sent. */
type Call = Readonly<{ operation: string; season: string; knownVersion: string | null }>;

/** The source, the season reads of games and box scores it is asked recorded in `calls`. */
function recorded(fake: StatsSource, calls: Call[]): StatsSource {
  const note = (operation: string, { season, knownVersion }: SeasonRequest): void => {
    calls.push({ operation, season, knownVersion });
  };
  return {
    ...fake,
    getSeasonGames: async (ctx, request) => {
      note('games', request);
      return fake.getSeasonGames(ctx, request);
    },
    getSeasonBoxScores: async (ctx, request) => {
      note('box_scores', request);
      return fake.getSeasonBoxScores(ctx, request);
    },
  };
}

/** Records every statement sent through `db`, those of its transactions included, whose sessions take its options. */
function recordStatements(db: Database, statements: string[]): void {
  const logger = {
    logQuery: (query: string) => {
      statements.push(query);
    },
  };
  Object.assign(db._.session, { logger, options: { logger } });
}

/** The refetch, the history requests and the fetch queue of a server configured by `variables`. */
async function load(variables: Readonly<Record<string, string>> = {}) {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache,stats-source');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_refetch');
  for (const [name, value] of Object.entries(variables)) {
    vi.stubEnv(name, value);
  }
  return {
    refetch: await import('./refetch'),
    history: await import('./history'),
    queue: await import('./fetch-queue'),
  };
}

describe('requestRefetch', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let clock: ReturnType<typeof fixedClock>;
  let fake: FakeStatsSource;
  let calls: Call[];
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
    fake = createFakeStatsSource();
    calls = [];
    const runs = await db
      .insert(taskRuns)
      .values({ taskKey: 'statistics-fetch', ...RUNNING })
      .returning({ id: taskRuns.id });
    taskRunId = runs[0]?.id ?? 0;
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Drains the queue on a clock that moves a second at each reading, so that a run that spins ends. */
  const run = async () => {
    const restore = installFakeClock({
      now: () => {
        clock.advance(SECOND);
        return clock.now();
      },
    });
    const ctx = {
      db,
      source: recorded(fake, calls),
      deadline: toEpochMs(clock.now() + TICKING_RUN_MS),
      signal: new AbortController().signal,
      taskRunId,
    };
    const outcome = await loaded.queue.processFetchQueue(ctx, QUIET);
    restore();
    return outcome;
  };
  /** The installation read, queued and read: every covered season's games, teams and directory. */
  const install = async () => {
    await loaded.history.requestInstallationRead(db);
    await run();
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
  /** The journal's entries of the owner's refetches, whole but for their identifiers. */
  const ownerRequests = async () => {
    const { id, ...columns } = getTableColumns(journalEntries);
    return db
      .select(columns)
      .from(journalEntries)
      .where(eq(journalEntries.messageKey, 'statistics_refetch_requested'))
      .orderBy(asc(id));
  };
  /** The requests that the quota of the source counted today. */
  const requestsUsed = async () => {
    const use = await periodUse(db, 'statsSource');
    const requests = use.find(({ key }) => key === 'quotas.statsSource.requestsPerDay');
    return requests?.used ?? expect.unreachable('the source counts its requests');
  };
  it('[STA-44] [STA-36] gives the earliest next attempt of its units, a unit that waits keeping its own, and refetches a history of three seasons in as many statements as one of two', async () => {
    await install();
    await insertPlayer(db, { source: 'p01' });
    await insertPlayer(db, { source: 'p08' });
    const waitsUntil = clock.now() + HOUR;
    // The games of 2024-25, refetched already, wait an hour after a setback.
    await loaded.queue.enqueue(db, {
      kind: 'season_games',
      season: '2024-25',
      isManualRefetch: true,
      priority: 5,
    });
    await db
      .update(fetchQueueItems)
      .set({ nextAttemptAt: new Date(waitsUntil) })
      .where(eq(fetchQueueItems.season, '2024-25'));

    await expect(
      loaded.refetch.requestRefetch(db, { kind: 'season', season: '2024-25', priority: 5 }),
    ).resolves.toStrictEqual(ok(clock.now()));
    await db
      .update(fetchQueueItems)
      .set({ nextAttemptAt: new Date(waitsUntil) })
      .where(eq(fetchQueueItems.season, '2024-25'));
    await expect(
      loaded.refetch.requestRefetch(db, { kind: 'season', season: '2024-25', priority: 3 }),
    ).resolves.toStrictEqual(ok(waitsUntil));
    const statements: string[] = [];
    recordStatements(db, statements);
    await loaded.refetch.requestRefetch(db, { kind: 'history', playerId: P08, priority: 5 });
    const forTwoSeasons = statements.length;
    statements.length = 0;
    await loaded.refetch.requestRefetch(db, { kind: 'history', playerId: P01, priority: 5 });
    expect(statements).toHaveLength(forTwoSeasons);
    // Its four or six units go into the queue in one of those statements.
    expect(
      statements.filter((query) => query.startsWith('insert into "fetch_queue_items"')),
    ).toHaveLength(1);
    await expect(units()).resolves.toStrictEqual([
      ...refetched('2024-25').map((unit) => ({ ...unit, priority: 3 })),
      ...refetched('2026-27'),
      ...refetched('2025-26'),
    ]);
  });

  it('[STA-44] queues a manual refetch of one game’s box scores at the level of its need, and refuses a game that is gone', async () => {
    await install();
    const [game] = await db
      .select({ id: games.id })
      .from(games)
      .where(eq(games.season, '2025-26'))
      .limit(1);
    const gameId = game?.id ?? 0;

    await expect(
      loaded.refetch.requestRefetch(db, { kind: 'game', gameId, priority: 3 }),
    ).resolves.toStrictEqual(ok(clock.now()));
    await expect(
      loaded.refetch.requestRefetch(db, { kind: 'game', gameId: GONE_GAME, priority: 3 }),
    ).resolves.toStrictEqual(err({ kind: 'game_not_found' }));
    await expect(units()).resolves.toStrictEqual([
      {
        kind: 'season_box_scores',
        season: '2025-26',
        gameId,
        isManualRefetch: true,
        priority: 3,
      },
    ]);
  });

  it('[STA-44] [STA-34] [CL-TRV-14] reads a stored season again whole, sending no stored version, every difference traced as a manual refetch', async () => {
    await install();
    await insertPlayer(db, { source: 'p01' });
    await loaded.history.requestHistory(db, { playerId: P01, pendingCaseDays: [] });
    await run();
    const [line] = await db
      .select({ gameId: boxScores.gameId, ref: games.sourceGameRef, assists: boxScores.assists })
      .from(boxScores)
      .innerJoin(games, eq(games.id, boxScores.gameId))
      .where(and(eq(boxScores.playerId, P01), eq(games.season, '2024-25')))
      .orderBy(asc(games.id))
      .limit(1);
    const assists = line?.assists ?? 0;
    fake.correctBoxScore({
      game: line?.ref ?? '',
      player: 'p01',
      counts: { assists: assists + 1 },
    });
    calls.length = 0;
    const requestsBefore = await requestsUsed();

    await expect(
      loaded.refetch.requestRefetch(db, { kind: 'season', season: '2024-25', priority: 5 }),
    ).resolves.toStrictEqual(ok(clock.now()));
    await expect(units()).resolves.toStrictEqual(refetched('2024-25'));
    await expect(run()).resolves.toStrictEqual(ok({ processed: 2, drained: true }));
    // The refetch consumes quota, as any read does (STA-44): three file requests.
    expect([calls, await requestsUsed()]).toStrictEqual([
      [
        { operation: 'games', season: '2024-25', knownVersion: null },
        { operation: 'box_scores', season: '2024-25', knownVersion: null },
      ],
      requestsBefore + SEASON_REFETCH_REQUESTS,
    ]);
    await expect(
      db
        .select({
          gameId: statCorrections.gameId,
          element: statCorrections.element,
          oldValue: statCorrections.oldValue,
          newValue: statCorrections.newValue,
          origin: statCorrections.origin,
        })
        .from(statCorrections),
    ).resolves.toStrictEqual([
      {
        gameId: line?.gameId,
        element: 'assists',
        oldValue: assists,
        newValue: assists + 1,
        origin: 'manual_refetch',
      },
    ]);
  });

  it('[STA-44] refetches every season of a player’s history, stored or not, and none for a player whose mapping is not established', async () => {
    await install();
    await insertPlayer(db, { source: 'p08' });
    await loaded.history.requestHistory(db, { playerId: P08, pendingCaseDays: [] });
    await run();
    const unmapped = await insertUnmappedPlayer(db, { displayName: 'Orrin Tamsby' });

    await expect(
      loaded.refetch.requestRefetch(db, { kind: 'history', playerId: P08, priority: 5 }),
    ).resolves.toStrictEqual(ok(clock.now()));
    await expect(
      loaded.refetch.requestRefetch(db, { kind: 'history', playerId: unmapped.id, priority: 5 }),
    ).resolves.toStrictEqual(ok(null));
    await expect(units()).resolves.toStrictEqual([
      ...refetched('2026-27'),
      ...refetched('2025-26'),
    ]);
  });

  it('answers that the statistics source is not configured for a history, queueing nothing', async () => {
    const broken = await load({ LOG_LEVEL: 'INFO' });

    await expect(
      broken.refetch.requestRefetch(db, { kind: 'history', playerId: P01, priority: 5 }),
    ).resolves.toStrictEqual({ ok: false, error: { kind: 'not_configured' } });
    await expect(units()).resolves.toStrictEqual([]);
  });

  it('[TRV-41] writes one journal entry for each request of a game, a season or a history, even when its units wait already', async () => {
    await install();
    await insertPlayer(db, { source: 'p08' });
    const [game] = await db.select({ id: games.id }).from(games).limit(1);
    const gameId = game?.id ?? 0;
    const entry = { occurredAt: new Date(clock.now()), ...REQUESTED };

    await loaded.refetch.requestRefetch(db, { kind: 'game', gameId, priority: 3 });
    await expect(ownerRequests()).resolves.toStrictEqual([entry]);
    await loaded.refetch.requestRefetch(db, { kind: 'season', season: '2026-27', priority: 3 });
    await expect(ownerRequests()).resolves.toStrictEqual([entry, entry]);
    await loaded.refetch.requestRefetch(db, { kind: 'history', playerId: P08, priority: 5 });
    await expect(ownerRequests()).resolves.toStrictEqual([entry, entry, entry]);
    const queued = await units();
    await loaded.refetch.requestRefetch(db, { kind: 'history', playerId: P08, priority: 5 });

    await expect(units()).resolves.toStrictEqual(queued);
    await expect(ownerRequests()).resolves.toStrictEqual([entry, entry, entry, entry]);
  });

  it('[TRV-41] writes no journal entry for a game that is gone, a source not configured or a history with no season', async () => {
    const unmapped = await insertUnmappedPlayer(db, { displayName: 'Orrin Tamsby' });
    const ofUnmapped = { kind: 'history', playerId: unmapped.id, priority: 5 } as const;

    await expect(
      loaded.refetch.requestRefetch(db, { kind: 'game', gameId: GONE_GAME, priority: 3 }),
    ).resolves.toStrictEqual(err({ kind: 'game_not_found' }));
    await expect(loaded.refetch.requestRefetch(db, ofUnmapped)).resolves.toStrictEqual(ok(null));
    const broken = await load({ LOG_LEVEL: 'INFO' });
    await expect(broken.refetch.requestRefetch(db, ofUnmapped)).resolves.toStrictEqual(
      err({ kind: 'not_configured' }),
    );

    await expect(ownerRequests()).resolves.toStrictEqual([]);
  });

  it('[TRV-41] queues no unit when the journal refuses the entry', async () => {
    await db.execute(sql`
      create function refuse_entry() returns trigger language plpgsql as $$
      begin raise exception 'The test refuses this entry.'; end $$`);
    await db.execute(sql`
      create trigger refuse_entry before insert on journal_entries
      for each row execute function refuse_entry()`);

    await expect(
      loaded.refetch.requestRefetch(db, { kind: 'season', season: '2025-26', priority: 5 }),
    ).rejects.toThrow('journal_entries');

    await expect(units()).resolves.toStrictEqual([]);
  });
});
