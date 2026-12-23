import { asc } from 'drizzle-orm';
import { refresh } from 'next/cache';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { requireSession } from '@/lib/auth';
import { createTestDatabase, fetchQueueItems } from '@/lib/db';
import {
  firstCoveredSeason,
  gameLog,
  indicators,
  requestRefetch,
  seasonsOf,
  seasonSpans,
} from '@/lib/games';
import { err, ok } from '@/lib/result';
import { requestRun } from '@/lib/scheduler';
import { registry } from '@/lib/tasks';
import { DATABASE_TEST_TIMEOUT_MS, insertPlayer } from '@/lib/testing';
import { fixedClock, gameDayStart, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { refetchStatistics } from './games-block-actions';

import type { RefetchState } from './games-block-actions';
import type { Database, getDb } from '@/lib/db';
import type { StoredGame } from '@/lib/games';
import type { RunRequest } from '@/lib/scheduler';
import type { TeamGame } from '@/lib/stats-engine';

const harness = vi.hoisted(() => ({ getDb: vi.fn<typeof getDb>() }));

vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession: vi.fn(),
}));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
// The reads of his season that the action checks a choice against, and the refetch, each the
// real one unless a test gives its answer.
vi.mock(import('@/lib/games'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    firstCoveredSeason: vi.fn(original.firstCoveredSeason),
    gameLog: vi.fn(original.gameLog),
    indicators: vi.fn(original.indicators),
    requestRefetch: vi.fn(original.requestRefetch),
    seasonSpans: vi.fn(original.seasonSpans),
    seasonsOf: vi.fn(original.seasonsOf),
  };
});
// A real pass cannot run here: the run request is recorded and its answer given by the test.
vi.mock(import('@/lib/scheduler'), async (importOriginal) => ({
  ...(await importOriginal()),
  requestRun: vi.fn(),
}));
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh: vi.fn(),
}));

// The owner refetches on 26 November 2026, at 10:00 in Paris, during 2026-27.
const AT = toEpochMs(Date.UTC(2026, 10, 26, 9));
const CURRENT = '2026-27';
const EARLIER = '2025-26';
const SESSION = { id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' } as const;
const STARTED: RunRequest = { ok: true, deferred: false };
const REQUESTED =
  'Refetch requested: the data will be read again in the order of the other requests, as the quota allows.';
const UNAVAILABLE = 'The app cannot request a refetch right now: try again in a few minutes.';
const NOTHING_TO_READ =
  'Nothing to refetch yet: the stats source lists none of his seasons. Try again after the next statistics update.';
const CHOOSE_SCOPE = 'Choose what to refetch: his whole history, one season or one game.';
const CHOOSE_SEASON = 'Choose one of his seasons in the list.';
const CHOOSE_GAME = 'Choose one of his games of this season in the list.';

/** A form with `fields`, each a name and a text. */
function formOf(fields: Readonly<Record<string, string>> = {}): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    formData.set(name, value);
  }
  return formData;
}

/** The answer of a refused refetch, with the field it concerns. */
function failed(message: string, field?: string): RefetchState {
  return {
    status: 'failed',
    message,
    fieldErrors: field === undefined ? {} : { [field]: [message] },
  };
}

/** One of his team games of 2026-27 on `day`, final unless told otherwise. */
function teamGame(
  id: number,
  day: string,
  status: StoredGame['status'] = 'final',
): TeamGame<StoredGame> {
  const scheduledStartAt = toEpochMs(gameDayStart(toIsoDate(day)));
  return {
    teamId: 3,
    participation: status === 'final' ? 'played' : null,
    minutes: null,
    game: {
      id,
      phase: 'regular_season',
      status,
      homeTeamId: 3,
      awayTeamId: 12,
      finalScore: status === 'final' ? { home: 101, away: 99 } : null,
      scheduledStartAt,
      consolidatedAt: null,
      homeLinesPublished: true,
      awayLinesPublished: true,
      isStartTimeTbd: false,
      gameDayOn: day,
      season: CURRENT,
      overtimeCount: 0,
      scheduleChangedAt: scheduledStartAt,
    },
  };
}

/**
 * A database of the test's own with a followed player whose indicators name 2026-27, whose
 * team log of that season holds the final game 80 and the scheduled game 81, and whose
 * seasons are 2025-26 and 2026-27.
 */
async function servedPlayer(): Promise<Readonly<{ db: Database; playerId: string }>> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  const player = await insertPlayer(database.db);
  vi.mocked(indicators).mockResolvedValue({
    indicatorSeason: CURRENT,
    gamesPlayedThisSeason: 3,
    averageMinutesThisSeason: 28,
    lastGamePlayedId: 80,
    lastGamePlayedOn: '2026-11-02',
    consecutiveTeamGamesMissed: 0,
  });
  vi.mocked(seasonSpans).mockResolvedValue([
    { season: CURRENT, firstGameOn: '2026-10-20', lastGameOn: null },
  ]);
  vi.mocked(gameLog).mockResolvedValue([
    teamGame(80, '2026-11-02'),
    teamGame(81, '2026-12-01', 'scheduled'),
  ]);
  vi.mocked(firstCoveredSeason).mockReturnValue(ok('1993-94'));
  vi.mocked(seasonsOf).mockResolvedValue([
    { season: EARLIER, coverage: 'covered' },
    { season: CURRENT, coverage: 'covered' },
  ]);
  return { db: database.db, playerId: player.id };
}

/**
 * The calls of `mock`, the test's database written "db", so that a failing assertion prints
 * the arguments that matter and never the whole database.
 */
function callsOf(
  mock: Readonly<{ mock: Readonly<{ calls: readonly (readonly unknown[])[] }> }>,
  db: Database,
): readonly (readonly unknown[])[] {
  return mock.mock.calls.map((call) => call.map((argument) => (argument === db ? 'db' : argument)));
}

/** The units of the fetch queue, in their order: kind, season, level and manual mark. */
async function queued(db: Database) {
  return db
    .select({
      kind: fetchQueueItems.kind,
      season: fetchQueueItems.season,
      priority: fetchQueueItems.priority,
      isManualRefetch: fetchQueueItems.isManualRefetch,
    })
    .from(fetchQueueItems)
    .orderBy(asc(fetchQueueItems.id));
}

/** The answer of the refetch of the player's page, sent with a form of `fields`. */
async function refetched(
  playerId: string,
  fields: Readonly<Record<string, string>>,
): Promise<RefetchState> {
  return await refetchStatistics(playerId, { status: 'idle' }, formOf(fields));
}

describe('refetchStatistics', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(requireSession).mockResolvedValue({ ok: true, value: SESSION });
    vi.mocked(requestRun).mockResolvedValue(STARTED);
  });

  it('[STA-44] [STA-40] queues a manual refetch of a season of the season in progress at level 3, then asks for a statistics-fetch run', async () => {
    const { db, playerId } = await servedPlayer();
    const atRunRequest: unknown[] = [];
    vi.mocked(requestRun).mockImplementationOnce(async () => {
      // The need is stored by the time the run is asked for.
      atRunRequest.push(await queued(db));
      return STARTED;
    });

    await expect(refetched(playerId, { scope: 'season', season: CURRENT })).resolves.toStrictEqual({
      status: 'succeeded',
      message: REQUESTED,
    });

    expect(atRunRequest).toStrictEqual([
      [
        { kind: 'season_games', season: CURRENT, priority: 3, isManualRefetch: true },
        { kind: 'season_box_scores', season: CURRENT, priority: 3, isManualRefetch: true },
      ],
    ]);
    expect(callsOf(vi.mocked(requestRun), db)).toStrictEqual([
      ['db', registry(), 'statistics-fetch'],
    ]);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('[STA-44] [STA-40] queues an earlier season at level 5, with the rest of the career', async () => {
    const { db, playerId } = await servedPlayer();

    await expect(refetched(playerId, { scope: 'season', season: EARLIER })).resolves.toStrictEqual({
      status: 'succeeded',
      message: REQUESTED,
    });

    await expect(queued(db)).resolves.toStrictEqual([
      { kind: 'season_games', season: EARLIER, priority: 5, isManualRefetch: true },
      { kind: 'season_box_scores', season: EARLIER, priority: 5, isManualRefetch: true },
    ]);
  });

  it('[STA-44] [STA-40] queues every season at level 5 while no indicator names his season in progress', async () => {
    const { db, playerId } = await servedPlayer();
    vi.mocked(indicators).mockResolvedValue(null);

    await refetched(playerId, { scope: 'season', season: CURRENT });

    await expect(queued(db)).resolves.toStrictEqual([
      { kind: 'season_games', season: CURRENT, priority: 5, isManualRefetch: true },
      { kind: 'season_box_scores', season: CURRENT, priority: 5, isManualRefetch: true },
    ]);
    expect(callsOf(vi.mocked(gameLog), db)).toStrictEqual([]);
  });

  it('[STA-44] [STA-40] [CL-STA-33] refetches one final game of his season at level 3', async () => {
    const { db, playerId } = await servedPlayer();
    vi.mocked(requestRefetch).mockResolvedValueOnce(ok(AT));

    await expect(refetched(playerId, { scope: 'game', game: '80' })).resolves.toStrictEqual({
      status: 'succeeded',
      message: REQUESTED,
    });

    expect(callsOf(vi.mocked(requestRefetch), db)).toContainEqual([
      'db',
      { kind: 'game', gameId: 80, priority: 3 },
    ]);
    expect(callsOf(vi.mocked(requestRun), db)).toContainEqual([
      'db',
      registry(),
      'statistics-fetch',
    ]);
    expect(callsOf(vi.mocked(gameLog), db)).toContainEqual([
      'db',
      playerId,
      gameDayStart(toIsoDate('2026-10-20')) - 1,
    ]);
  });

  it('[STA-44] [STA-40] refetches his whole history at level 5', async () => {
    const { db, playerId } = await servedPlayer();
    vi.mocked(requestRefetch).mockResolvedValueOnce(ok(AT));

    await expect(refetched(playerId, { scope: 'history' })).resolves.toStrictEqual({
      status: 'succeeded',
      message: REQUESTED,
    });

    expect(callsOf(vi.mocked(requestRefetch), db)).toContainEqual([
      'db',
      { kind: 'history', playerId, priority: 5 },
    ]);
    expect(requestRun).toHaveBeenCalledOnce();
    expect(requireSession).toHaveBeenCalledWith(`/players/${playerId}`);
  });

  it.each<readonly [string, RunRequest]>([
    ['started at once', { ok: true, deferred: false }],
    ['deferred behind a run of the task', { ok: true, deferred: true }],
    ['refused while the task is not active yet', { ok: false, error: { kind: 'inactive_task' } }],
  ])(
    '[STA-44] [TRV-33] says the refetch is requested, its need queued, when the run is %s',
    async (_case, answer) => {
      const { db, playerId } = await servedPlayer();
      vi.mocked(requestRun).mockResolvedValueOnce(answer);

      await expect(
        refetched(playerId, { scope: 'season', season: EARLIER }),
      ).resolves.toStrictEqual({ status: 'succeeded', message: REQUESTED });

      await expect(queued(db)).resolves.toHaveLength(2);
      expect(callsOf(vi.mocked(requestRun), db)).toContainEqual([
        'db',
        registry(),
        'statistics-fetch',
      ]);
    },
  );

  it('[CL-STA-33] refuses a season that is not his, and queues nothing nor asks for a run', async () => {
    const { db, playerId } = await servedPlayer();

    await expect(
      refetched(playerId, { scope: 'season', season: '2019-20' }),
    ).resolves.toStrictEqual(failed(CHOOSE_SEASON, 'season'));
    await expect(refetched(playerId, { scope: 'season' })).resolves.toStrictEqual(
      failed(CHOOSE_SEASON, 'season'),
    );

    await expect(queued(db)).resolves.toStrictEqual([]);
    expect(callsOf(vi.mocked(requestRun), db)).toStrictEqual([]);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('[CL-STA-33] refuses a game that is not a final game of his season, and queues nothing', async () => {
    const { playerId } = await servedPlayer();

    for (const game of ['81', '999', '']) {
      await expect(refetched(playerId, { scope: 'game', game })).resolves.toStrictEqual(
        failed(CHOOSE_GAME, 'game'),
      );
    }

    expect(requestRefetch).not.toHaveBeenCalled();
    expect(requestRun).not.toHaveBeenCalled();
  });

  it('[STA-44] refuses a form that chose no scope', async () => {
    const { playerId } = await servedPlayer();

    await expect(refetched(playerId, {})).resolves.toStrictEqual(failed(CHOOSE_SCOPE, 'scope'));
    await expect(refetched(playerId, { scope: 'everything' })).resolves.toStrictEqual(
      failed(CHOOSE_SCOPE, 'scope'),
    );

    expect(requestRefetch).not.toHaveBeenCalled();
  });

  it('[STA-44] says a game gone from the schedule cannot be refetched, and asks for no run', async () => {
    const { playerId } = await servedPlayer();

    // Game 80 of the team log is stored nowhere in this database: games answers game_not_found.
    await expect(refetched(playerId, { scope: 'game', game: '80' })).resolves.toStrictEqual(
      failed('This game is no longer in the schedule: reload the page to choose another one.'),
    );

    expect(requestRefetch).toHaveBeenCalledOnce();
    expect(requestRun).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('[STA-44] says the history cannot be refetched while the stats source is not configured, and asks for no run', async () => {
    const { playerId } = await servedPlayer();
    vi.mocked(requestRefetch).mockResolvedValueOnce(err({ kind: 'not_configured' }));

    await expect(refetched(playerId, { scope: 'history' })).resolves.toStrictEqual(
      failed(
        'The stats source is not set up, so nothing can be refetched: set up its access first.',
      ),
    );

    expect(requestRefetch).toHaveBeenCalledOnce();
    expect(requestRun).not.toHaveBeenCalled();
  });

  it('[STA-44] says there is nothing to refetch when his history holds no season, and asks for no run', async () => {
    const { playerId } = await servedPlayer();
    vi.mocked(requestRefetch).mockResolvedValueOnce(ok(null));

    await expect(refetched(playerId, { scope: 'history' })).resolves.toStrictEqual(
      failed(NOTHING_TO_READ),
    );

    expect(requestRun).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('[STA-44] refetches nothing for a malformed identifier, which names no player', async () => {
    await expect(refetched('not-a-player', { scope: 'history' })).resolves.toStrictEqual(
      failed(NOTHING_TO_READ),
    );

    expect(harness.getDb).not.toHaveBeenCalled();
    expect(requestRefetch).not.toHaveBeenCalled();
  });

  it('[IHM-10] [TRV-58] sends a device without an open session to the login page, and queues nothing', async () => {
    const { db, playerId } = await servedPlayer();
    const logIn = `/log-in?next=%2Fplayers%2F${playerId}`;
    const redirected: unknown = expect.stringContaining(`;${logIn};`);
    vi.mocked(requireSession).mockResolvedValue({
      ok: false,
      error: { kind: 'log-in', redirect: logIn, ended: null },
    });

    await expect(refetched(playerId, { scope: 'history' })).rejects.toMatchObject({
      digest: redirected,
    });

    await expect(queued(db)).resolves.toStrictEqual([]);
    expect(callsOf(vi.mocked(requestRun), db)).toStrictEqual([]);
  });

  it('says the refetch cannot be requested when the session cannot be checked or the database fails', async () => {
    const { playerId } = await servedPlayer();
    vi.mocked(requireSession).mockResolvedValueOnce({
      ok: false,
      error: { kind: 'database-not-configured' },
    });

    await expect(refetched(playerId, { scope: 'history' })).resolves.toStrictEqual(
      failed(UNAVAILABLE),
    );

    harness.getDb.mockResolvedValueOnce({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(refetched(playerId, { scope: 'history' })).resolves.toStrictEqual(
      failed(UNAVAILABLE),
    );
    expect(requestRefetch).not.toHaveBeenCalled();
  });
});
