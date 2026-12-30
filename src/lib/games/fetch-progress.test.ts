import { asc } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, fetchQueueItems, statsSourceVersions, taskRuns } from '@/lib/db';
import { setParam } from '@/lib/params';
import { withQuota } from '@/lib/quotas';
import { ok } from '@/lib/result';
import { createFakeStatsSource } from '@/lib/stats-source';
import { DATABASE_TEST_TIMEOUT_MS, insertPlayer, leaguePlayerId } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { FetchQueueHooks } from './types';
import type { Database } from '@/lib/db';
import type { FakeStatsSource, SeasonRequest, StatsSource } from '@/lib/stats-source';

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 86_400_000;
// The budget of a run on a clock that moves a second at each reading: 600 readings.
const TICKING_RUN_MS = 10 * MINUTE;
const NOW = toEpochMs(Date.UTC(2026, 10, 25, 9));
// The quota of the source is counted per UTC day: the day of NOW, and the next one.
const TODAY = toEpochMs(Date.UTC(2026, 10, 25));
const NEXT_UTC_DAY = toEpochMs(Date.UTC(2026, 10, 26));
// Of the 25 requests a day, levels 3 to 5 may use 22.5 (STA-39), so 22 leave only the reserve.
const REQUESTS_PER_DAY = 25;
const USED_BEFORE_THE_RESERVE = 22;
// 20 requests used today leave 2.5 of the 22.5: two files today.
const USED_TODAY = 20;
// A download of the size of the largest file, which a file of the estimate is taken at.
const LARGEST_FILE_BYTES = 17_900_000;
// The run of the statistics fetch that reads the queue, started when it was due.
const RUNNING = {
  trigger: 'scheduled',
  dueAt: new Date(NOW),
  startedAt: new Date(NOW),
  passId: '5b0e2c4d-8a17-4f36-9c21-3d7e6a9f0b58',
} as const;
const P01 = leaguePlayerId('p01');
const P08 = leaguePlayerId('p08');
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

/** The progress of a read of `seasonsTotal` seasons, finished once each is read. */
const progress = (seasonsRead: number, seasonsTotal: number, estimatedEndAt: number | null) =>
  ok({ seasonsRead, seasonsTotal, isFinished: seasonsRead === seasonsTotal, estimatedEndAt });

/** The source, the season reads it is asked recorded in `calls` as "operation season". */
function recorded(fake: StatsSource, calls: string[]): StatsSource {
  const note = (operation: string, { season }: SeasonRequest): void => {
    calls.push(`${operation} ${season}`);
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

/** The progress, the history requests and the fetch queue of a server configured by `variables`. */
async function load(variables: Readonly<Record<string, string>> = {}) {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache,stats-source');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_fetch_progress');
  for (const [name, value] of Object.entries(variables)) {
    vi.stubEnv(name, value);
  }
  return {
    progress: await import('./fetch-progress'),
    history: await import('./history'),
    queue: await import('./fetch-queue'),
  };
}

describe('fetchProgress', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let clock: ReturnType<typeof fixedClock>;
  let fake: FakeStatsSource;
  let calls: string[];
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
  const install = async () => {
    await loaded.history.requestInstallationRead(db);
    await run();
  };
  /** Enters a limit of the source's quota as the owner would, its override at `version`. */
  const enter = async (
    key: 'quotas.statsSource.requestsPerDay' | 'quotas.statsSource.megabytesPerDay',
    value: number,
    version = 0,
  ) => {
    const saved = await db.transaction(async (tx) =>
      setParam(tx, { key, value, expectedVersion: version }),
    );
    if (!saved.ok) {
      throw new Error(`The limit ${key} was not entered.`);
    }
  };

  it('[STA-41] [CL-STA-29] reports the installation read as the covered seasons read, with no estimate while no quota is entered', async () => {
    await expect(loaded.progress.fetchProgress(db)).resolves.toStrictEqual(progress(0, 3, null));
    await loaded.history.requestInstallationRead(db);
    await expect(loaded.progress.fetchProgress(db)).resolves.toStrictEqual(progress(0, 3, null));
    await run();
    await expect(loaded.progress.fetchProgress(db)).resolves.toStrictEqual(progress(3, 3, null));
  });

  it('[STA-41] [CL-STA-15] estimates the end from the entered quota outside its reserve, a file of the largest size each, the tighter limit ruling', async () => {
    await enter('quotas.statsSource.requestsPerDay', REQUESTS_PER_DAY);
    // Nothing that the queue reads is pending, the publication probe being the daily update's own.
    await db
      .insert(fetchQueueItems)
      .values({ statsSource: 'sportsdataverse_espn', kind: 'publication_probe', priority: 3 });
    await expect(loaded.progress.fetchProgress(db)).resolves.toStrictEqual(progress(0, 3, null));
    await loaded.history.requestInstallationRead(db);

    // Six units at 22 files a day, 22.5 of the 25 requests: read by the end of today.
    await expect(loaded.progress.fetchProgress(db)).resolves.toStrictEqual(
      progress(0, 3, TODAY + DAY),
    );
    // 50 MB a day, 45 outside the reserve, hold 2 files of 17.9 MB: three days.
    await enter('quotas.statsSource.megabytesPerDay', 50);
    await expect(loaded.progress.fetchProgress(db)).resolves.toStrictEqual(
      progress(0, 3, TODAY + 3 * DAY),
    );
    // 19 MB a day hold no file outside the reserve: no end.
    await enter('quotas.statsSource.megabytesPerDay', 19, 1);
    await expect(loaded.progress.fetchProgress(db)).resolves.toStrictEqual(progress(0, 3, null));
  });

  /** Makes `times` calls of one request each under the quota of the source, as levels 3 to 5 do. */
  const useRequests = async (times: number) => {
    const call = { deadline: toEpochMs(NOW + DAY), signal: new AbortController().signal };
    for (let used = 0; used < times; used += 1) {
      await withQuota(
        db,
        { service: 'statsSource', estimate: { requests: 1 }, priority: false },
        async () => fake.getSeasonGames(call, { season: '2025-26', knownVersion: null }),
      );
    }
  };

  it('[STA-41] [CL-STA-15] [CL-TRV-12] gives today only what its use leaves of the quota, and the rest of the units to the next days', async () => {
    await enter('quotas.statsSource.requestsPerDay', REQUESTS_PER_DAY);
    await useRequests(USED_TODAY);
    await loaded.history.requestInstallationRead(db);

    // Six units: two today, the four others on the next UTC day.
    await expect(loaded.progress.fetchProgress(db)).resolves.toStrictEqual(
      progress(0, 3, NEXT_UTC_DAY + DAY),
    );
  });

  it('[STA-41] [CL-STA-15] [CL-TRV-12] gives today only what its megabytes used leave of the megabytes a day', async () => {
    await enter('quotas.statsSource.megabytesPerDay', 50);
    await withQuota(
      db,
      { service: 'statsSource', estimate: { requests: 1 }, priority: false },
      async () => {
        await Promise.resolve();
        const call = { httpRequests: 1, bytesReceived: LARGEST_FILE_BYTES, fileRequests: 1 };
        return { ok: true, value: null, call } as const;
      },
    );
    await loaded.history.requestInstallationRead(db);

    // 45 MB outside the reserve, 17.9 used: 1.5 files today, then 2 a day for the 4.5 others.
    await expect(loaded.progress.fetchProgress(db)).resolves.toStrictEqual(
      progress(0, 3, TODAY + 4 * DAY),
    );
  });

  it('[STA-41] [CL-STA-29] [CL-STA-30] counts a finished installation read without the current season that the source may not publish yet', async () => {
    await db.insert(statsSourceVersions).values(
      ['2024-25', '2025-26'].flatMap((season) =>
        (['season_games', 'season_players'] as const).map((resource) => ({
          statsSource: 'sportsdataverse_espn' as const,
          resource,
          season,
          version: 'v1',
          fetchedAt: new Date(NOW),
        })),
      ),
    );

    await expect(loaded.progress.fetchProgress(db)).resolves.toStrictEqual(progress(2, 2, null));
  });

  it('[STA-41] reports a player’s history as his seasons read of the seasons where the directory lists him', async () => {
    await install();
    await insertPlayer(db, { source: 'p08' });
    await expect(loaded.progress.fetchProgress(db, P08)).resolves.toStrictEqual(
      progress(0, 2, null),
    );
    // His lines of 2026-27 alone.
    await loaded.queue.enqueue(db, {
      kind: 'season_box_scores',
      season: '2026-27',
      isManualRefetch: false,
      priority: 5,
    });
    await run();

    await expect(loaded.progress.fetchProgress(db, P08)).resolves.toStrictEqual(
      progress(1, 2, null),
    );
    await expect(
      loaded.history.requestHistory(db, { playerId: P08, pendingCaseDays: [] }),
    ).resolves.toStrictEqual(ok([{ season: '2025-26', priority: 5 }]));
    await run();
    await expect(loaded.progress.fetchProgress(db, P08)).resolves.toStrictEqual(
      progress(2, 2, null),
    );
  });

  it('[STA-41] counts a season read without a game of the player as read, the history finished once each is', async () => {
    await install();
    await insertPlayer(db, { source: 'p08' });
    const readBoxScores = async (season: string) =>
      db.insert(statsSourceVersions).values({
        statsSource: 'sportsdataverse_espn',
        resource: 'season_box_scores',
        season,
        version: 'v1',
        fetchedAt: new Date(clock.now()),
      });

    await expect(loaded.progress.fetchProgress(db, P08)).resolves.toStrictEqual(
      progress(0, 2, null),
    );
    await readBoxScores('2025-26');
    await expect(loaded.progress.fetchProgress(db, P08)).resolves.toStrictEqual(
      progress(1, 2, null),
    );
    await readBoxScores('2026-27');
    await expect(loaded.progress.fetchProgress(db, P08)).resolves.toStrictEqual(
      progress(2, 2, null),
    );
  });

  it('[CA-STA-13] [STA-39] [STA-41] queues a new career while only the reserve is left, which still serves the schedule, shows the progress and resumes at the renewal', async () => {
    await install();
    await insertPlayer(db, { source: 'p01' });
    await insertPlayer(db, { source: 'p08' });
    await loaded.history.requestHistory(db, { playerId: P01, pendingCaseDays: [] });
    await enter('quotas.statsSource.requestsPerDay', REQUESTS_PER_DAY);
    await useRequests(USED_BEFORE_THE_RESERVE);
    calls.length = 0;

    // The new career: its seasons are the units of p01's, one per scope (STA-42).
    await expect(
      loaded.history.requestHistory(db, { playerId: P08, pendingCaseDays: [] }),
    ).resolves.toStrictEqual(
      ok([
        { season: '2026-27', priority: 5 },
        { season: '2025-26', priority: 5 },
      ]),
    );
    // The schedule of the current season, at level 2 (STA-40).
    await loaded.queue.enqueue(db, {
      kind: 'season_games',
      season: '2026-27',
      isManualRefetch: false,
      priority: 2,
    });
    await run();
    expect(calls).toStrictEqual(['games 2026-27']);
    await expect(
      db
        .select({ season: fetchQueueItems.season, waitReason: fetchQueueItems.waitReason })
        .from(fetchQueueItems)
        .orderBy(asc(fetchQueueItems.id)),
    ).resolves.toStrictEqual(
      ['2026-27', '2025-26', '2024-25'].map((season) => ({ season, waitReason: null })),
    );
    // Three units at 22 files a day from the renewal: by the end of that day. The deferred
    // units wait for the renewal, not for the retry interval.
    const deferred = [
      await loaded.progress.fetchProgress(db, P01),
      await loaded.queue.nextDueAt(db),
    ];
    expect(deferred).toStrictEqual([progress(0, 3, NEXT_UTC_DAY + DAY), NEXT_UTC_DAY]);

    clock.advance(NEXT_UTC_DAY - clock.now() + MINUTE);
    await run();
    // A finished history has no end to estimate, whatever else the queue holds.
    await loaded.queue.enqueue(db, { kind: 'player_records', isManualRefetch: false, priority: 5 });
    const resumed = [
      await loaded.progress.fetchProgress(db, P01),
      await loaded.history.seasonsComplete(db, P08),
    ];
    expect(resumed).toStrictEqual([progress(3, 3, null), ok(true)]);
  });

  it('answers that the statistics source is not configured', async () => {
    const broken = await load({ LOG_LEVEL: 'INFO' });
    const notConfigured = { ok: false, error: { kind: 'not_configured' } };

    await expect(broken.progress.fetchProgress(db)).resolves.toStrictEqual(notConfigured);
    await expect(broken.progress.fetchProgress(db, P01)).resolves.toStrictEqual(notConfigured);
  });
});
