import { and, asc, desc, eq, getTableColumns, or } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  fetchQueueItems,
  games,
  journalEntries,
  playerDirectoryEntries,
  teamSourceRefs,
} from '@/lib/db';
import { registry } from '@/lib/tasks';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertLeagueSeason,
  insertPlayer,
  insertUnmappedPlayer,
  leaguePlayerId,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { refetchFromStatus } from './refetch-actions';

import type { requireSession } from '@/lib/auth';
import type { Database, getDb } from '@/lib/db';
import type { ActionState } from '@/lib/result';
import type { requestRun, RunRequest } from '@/lib/scheduler';

const doubles = vi.hoisted(() => ({
  getDb: vi.fn<typeof getDb>(),
  requireSession: vi.fn<typeof requireSession>(),
  requestRun: vi.fn<typeof requestRun>(),
  refresh: vi.fn<() => void>(),
}));

vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession: doubles.requireSession,
}));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: doubles.getDb,
}));
vi.mock(import('@/lib/scheduler'), async (importOriginal) => ({
  ...(await importOriginal()),
  requestRun: doubles.requestRun,
}));
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh: doubles.refresh,
}));

// The owner refetches on 8 November 2026 at noon in New York, 18:00 in Paris: the league has
// played 2026-27 up to 7 November.
const AT = toEpochMs(Date.UTC(2026, 10, 8, 17));
const TWO_HOURS_MS = 2 * 3_600_000;
const THREE_HOURS_MS = 3 * 3_600_000;
const CURRENT = '2026-27';
const EARLIER = '2025-26';
const HIS_TEAM = '1';
const P01 = leaguePlayerId('p01');
const P04 = leaguePlayerId('p04');
const NO_GAME = '999999';
const SESSION = { id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' } as const;
const CHOOSE_SCOPE =
  'Choose what to refetch: one game, one season or the whole history of one player.';
const CHOOSE_GAME = 'Choose one of the games of the list.';
const CHOOSE_SEASON = 'Choose one of the seasons of the list.';
const CHOOSE_PLAYER = 'Choose one of the players of the list.';
const NOTHING_TO_READ =
  'Nothing to refetch yet: the stats source lists no season of this player. Try again after the next statistics update.';
const NOT_CONFIGURED =
  'The stats source is not set up, so nothing can be refetched: set up its access first.';
const UNAVAILABLE = 'The app cannot request a refetch right now: try again in a few minutes.';
/** The entry of one request, whole but for its identifier (TRV-41). */
const ENTRY = {
  occurredAt: new Date(AT),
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

type Fields = Readonly<Record<string, string>>;

/** The answer of a request that went through, its next read written `date` in New York. */
function succeeded(date: string): ActionState {
  return {
    status: 'succeeded',
    message: `Refetch requested: the data will be read again from ${date}, in the order of the other requests, as the quota allows.`,
  };
}

/** The answer of a refused refetch, with the field it concerns. */
function failed(message: string, field?: string): ActionState {
  return {
    status: 'failed',
    message,
    fieldErrors: field === undefined ? {} : { [field]: [message] },
  };
}

/** The answer to the form of the status screen, sent with `fields` to `action`. */
async function sent(fields: Fields, action = refetchFromStatus): Promise<ActionState> {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    formData.set(name, value);
  }
  return action({ status: 'idle' }, formData);
}

/** The units of the fetch queue, in their order. */
async function queued(db: Database) {
  return db
    .select({
      kind: fetchQueueItems.kind,
      season: fetchQueueItems.season,
      gameId: fetchQueueItems.gameId,
      priority: fetchQueueItems.priority,
      isManualRefetch: fetchQueueItems.isManualRefetch,
    })
    .from(fetchQueueItems)
    .orderBy(asc(fetchQueueItems.id));
}

/** The two units of a manual refetch of `season` at level `priority`. */
const seasonUnits = (season: string, priority: number) =>
  ['season_games', 'season_box_scores'].map((kind) => ({
    kind,
    season,
    gameId: null,
    priority,
    isManualRefetch: true,
  }));

/** The journal's entries of the owner's refetches. */
async function entries(db: Database) {
  const { id, ...columns } = getTableColumns(journalEntries);
  return db
    .select(columns)
    .from(journalEntries)
    .where(eq(journalEntries.messageKey, 'statistics_refetch_requested'))
    .orderBy(asc(id));
}

/** What a refused request leaves: no unit, no entry, no run asked for and no refresh. */
async function expectUntouched(db: Database): Promise<void> {
  await expect(queued(db)).resolves.toStrictEqual([]);
  await expect(entries(db)).resolves.toStrictEqual([]);
  // Counted: a failing assertion on the calls themselves would print the whole database.
  const calls = [doubles.requestRun, doubles.refresh].map(({ mock }) => mock.calls.length);
  expect(calls).toStrictEqual([0, 0]);
}

describe('refetchFromStatus', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let gameId: number;
  let teamId: number;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await insertLeagueSeason(db, EARLIER);
    await insertLeagueSeason(db, CURRENT);
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
    const [team] = await db
      .select({ id: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, HIS_TEAM));
    teamId = team?.id ?? 0;
    // The directory lists p01 in both seasons, and p04 in none.
    await insertPlayer(db, { source: 'p01', overrides: { currentTeamId: teamId } });
    await insertPlayer(db, { source: 'p04' });
    await db.insert(playerDirectoryEntries).values(
      [EARLIER, CURRENT].map((season) => ({
        statsSource: 'sportsdataverse_espn' as const,
        season,
        sourcePlayerRef: 'p01',
        displayName: 'Ansel Varga',
        searchNames: ['ansel varga'],
        fetchedAt: new Date(AT),
      })),
    );
    const ofHisTeam = or(eq(games.homeTeamId, teamId), eq(games.awayTeamId, teamId));
    const [game] = await db
      .select({ id: games.id })
      .from(games)
      .where(and(eq(games.status, 'final'), ofHisTeam))
      .orderBy(desc(games.scheduledStartAt))
      .limit(1);
    gameId = game?.id ?? 0;
    doubles.getDb.mockReset().mockResolvedValue({ ok: true, db });
    doubles.requireSession.mockReset().mockResolvedValue({ ok: true, value: SESSION });
    doubles.requestRun.mockReset().mockResolvedValue({ ok: true, deferred: false });
    doubles.refresh.mockReset();
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[STA-44] [CL-STA-36] queues a recent game at level 3 and answers the instant of its next read in the owner’s zone', async () => {
    await expect(sent({ scope: 'game', game: String(gameId) })).resolves.toStrictEqual(
      succeeded('Sun 8 Nov 2026, 12:00'),
    );

    await expect(queued(db)).resolves.toStrictEqual([
      { kind: 'season_box_scores', season: CURRENT, gameId, priority: 3, isManualRefetch: true },
    ]);
    expect(doubles.refresh).toHaveBeenCalledOnce();
  });

  it.each([
    { season: CURRENT, priority: 3 },
    { season: EARLIER, priority: 5 },
  ])(
    '[STA-44] [CL-STA-36] queues the season $season at level $priority',
    async ({ season, priority }) => {
      await expect(sent({ scope: 'season', season })).resolves.toStrictEqual(
        succeeded('Sun 8 Nov 2026, 12:00'),
      );

      await expect(queued(db)).resolves.toStrictEqual(seasonUnits(season, priority));
    },
  );

  it('[STA-44] [CL-STA-36] queues the whole history of a player at level 5', async () => {
    await expect(sent({ scope: 'history', player: P01 })).resolves.toStrictEqual(
      succeeded('Sun 8 Nov 2026, 12:00'),
    );

    await expect(queued(db)).resolves.toStrictEqual([
      ...seasonUnits(CURRENT, 5),
      ...seasonUnits(EARLIER, 5),
    ]);
  });

  it('[STA-44] answers the later instant of a unit that waits already', async () => {
    await sent({ scope: 'season', season: EARLIER });
    await db
      .update(fetchQueueItems)
      .set({ nextAttemptAt: new Date(AT + THREE_HOURS_MS) })
      .where(eq(fetchQueueItems.season, EARLIER));

    await expect(sent({ scope: 'season', season: EARLIER })).resolves.toStrictEqual(
      succeeded('Sun 8 Nov 2026, 15:00'),
    );
  });

  it('[STA-44] answers the present instant for a unit that was due before the request and is not read yet', async () => {
    await sent({ scope: 'season', season: EARLIER });
    await db
      .update(fetchQueueItems)
      .set({ nextAttemptAt: new Date(AT - TWO_HOURS_MS) })
      .where(eq(fetchQueueItems.season, EARLIER));

    await expect(sent({ scope: 'season', season: EARLIER })).resolves.toStrictEqual(
      succeeded('Sun 8 Nov 2026, 12:00'),
    );
  });

  it('[TRV-41] has stored its units and one journal entry when it asks for the run of statistics-fetch', async () => {
    const atRunRequest: unknown[] = [];
    doubles.requestRun.mockImplementationOnce(async () => {
      atRunRequest.push(await queued(db), await entries(db));
      return { ok: true, deferred: false };
    });

    await sent({ scope: 'season', season: CURRENT });

    expect(atRunRequest).toStrictEqual([seasonUnits(CURRENT, 3), [ENTRY]]);
    await expect(entries(db)).resolves.toStrictEqual([ENTRY]);
    // Compared apart: a failing assertion on the database itself would print it whole.
    expect(
      doubles.requestRun.mock.calls.map(([on, ...rest]) => [on === db, ...rest]),
    ).toStrictEqual([[true, registry(), 'statistics-fetch']]);
  });

  it.each<readonly [string, RunRequest]>([
    ['deferred', { ok: true, deferred: true }],
    ['refused as inactive_task', { ok: false, error: { kind: 'inactive_task' } }],
  ])('[STA-44] [CL-TRV-35] answers the same with a run %s', async (_case, answer) => {
    doubles.requestRun.mockResolvedValueOnce(answer);

    await expect(sent({ scope: 'season', season: CURRENT })).resolves.toStrictEqual(
      succeeded('Sun 8 Nov 2026, 12:00'),
    );

    await expect(queued(db)).resolves.toStrictEqual(seasonUnits(CURRENT, 3));
    expect(doubles.refresh).toHaveBeenCalledOnce();
  });

  it.each<Readonly<{ what: string; fields: Fields; answer: ActionState }>>([
    {
      what: 'a game that is not offered',
      fields: { scope: 'game', game: NO_GAME },
      answer: failed(CHOOSE_GAME, 'game'),
    },
    { what: 'no game', fields: { scope: 'game' }, answer: failed(CHOOSE_GAME, 'game') },
    {
      what: 'a season that is not offered',
      fields: { scope: 'season', season: '2019-20' },
      answer: failed(CHOOSE_SEASON, 'season'),
    },
    { what: 'no season', fields: { scope: 'season' }, answer: failed(CHOOSE_SEASON, 'season') },
    {
      what: 'a player who is not followed',
      fields: { scope: 'history', player: leaguePlayerId('p09') },
      answer: failed(CHOOSE_PLAYER, 'player'),
    },
    { what: 'no player', fields: { scope: 'history' }, answer: failed(CHOOSE_PLAYER, 'player') },
    {
      what: 'a history with no season',
      fields: { scope: 'history', player: P04 },
      answer: failed(NOTHING_TO_READ),
    },
  ])(
    '[STA-44] [TRV-41] refuses $what, writing nothing and asking for no run',
    async ({ fields, answer }) => {
      await expect(sent(fields)).resolves.toStrictEqual(answer);

      await expectUntouched(db);
    },
  );

  it('[STA-44] refuses a stored game and a followed player that the screen does not offer', async () => {
    const unmapped = await insertUnmappedPlayer(db, { displayName: 'Orrin Tamsby' });
    const [old] = await db
      .select({ id: games.id })
      .from(games)
      .where(and(eq(games.season, EARLIER), eq(games.homeTeamId, teamId)))
      .limit(1);

    await expect(sent({ scope: 'game', game: String(old?.id) })).resolves.toStrictEqual(
      failed(CHOOSE_GAME, 'game'),
    );
    await expect(sent({ scope: 'history', player: unmapped.id })).resolves.toStrictEqual(
      failed(CHOOSE_PLAYER, 'player'),
    );

    await expectUntouched(db);
  });

  it.each<Fields>([{}, { scope: 'everything' }])(
    '[STA-44] refuses the scope of %o before it asks for the database',
    async (fields) => {
      await expect(sent(fields)).resolves.toStrictEqual(failed(CHOOSE_SCOPE, 'scope'));

      expect(doubles.getDb).not.toHaveBeenCalled();
      await expectUntouched(db);
    },
  );

  it('[STA-44] [TRV-41] says that a game which left the schedule since the choices were read is gone', async () => {
    const transaction = db.transaction.bind(db);
    vi.spyOn(db, 'transaction').mockImplementationOnce(async (run) => {
      await db.delete(games).where(eq(games.id, gameId));
      return transaction(run);
    });

    await expect(sent({ scope: 'game', game: String(gameId) })).resolves.toStrictEqual(
      failed('This game is no longer in the schedule: reload the page to choose another one.'),
    );

    await expectUntouched(db);
  });

  it('[STA-44] [TRV-41] refuses a history while the stats source is not configured, and offers no season', async () => {
    vi.resetModules();
    vi.stubEnv('LOG_LEVEL', 'INFO');
    const unconfigured = await import('./refetch-actions');

    await expect(
      sent({ scope: 'history', player: P01 }, unconfigured.refetchFromStatus),
    ).resolves.toStrictEqual(failed(NOT_CONFIGURED));
    await expect(
      sent({ scope: 'season', season: CURRENT }, unconfigured.refetchFromStatus),
    ).resolves.toStrictEqual(failed(CHOOSE_SEASON, 'season'));

    await expectUntouched(db);
  });

  it('[STA-44] says that no refetch can be requested without a database', async () => {
    doubles.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(sent({ scope: 'season', season: CURRENT })).resolves.toStrictEqual(
      failed(UNAVAILABLE),
    );

    await expectUntouched(db);
  });

  it('[TRV-58] sends a device without an open session to the login page that returns to /status, before anything else', async () => {
    const redirected: unknown = expect.stringContaining(';/log-in?next=%2Fstatus;');
    doubles.requireSession.mockResolvedValue({
      ok: false,
      error: { kind: 'log-in', redirect: '/log-in?next=%2Fstatus', ended: null },
    });

    // A choice that an open session would queue, then one that it would refuse.
    await expect(sent({ scope: 'season', season: CURRENT })).rejects.toMatchObject({
      digest: redirected,
    });
    await expect(sent({})).rejects.toMatchObject({ digest: redirected });

    expect(doubles.requireSession.mock.calls).toStrictEqual([['/status'], ['/status']]);
    expect(doubles.getDb).not.toHaveBeenCalled();
    await expectUntouched(db);
  });

  it('[TRV-58] [TRV-64] answers a fixed sentence, which names no variable, when the session cannot be checked', async () => {
    doubles.requireSession.mockResolvedValue({
      ok: false,
      error: { kind: 'invalid-server-env', variables: ['DATABASE_URL', 'FINGERPRINT_KEY'] },
    });

    await expect(sent({ scope: 'season', season: CURRENT })).resolves.toStrictEqual(
      failed(UNAVAILABLE),
    );

    expect(doubles.getDb).not.toHaveBeenCalled();
    await expectUntouched(db);
  });
});
