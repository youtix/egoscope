import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ZodError } from 'zod';

import { createRequest } from '@/lib/backtests';
import {
  articleParts,
  backtestRequests,
  createTestDatabase,
  followedPlayers,
  playerStatusChanges,
  serveTestDatabase,
} from '@/lib/db';
import { err } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertEventType,
  insertPlayer,
  insertPressSource,
  insertRequest,
  insertUnmappedPlayer,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import {
  pausePlayerAction,
  reactivatePlayerAction,
  withdrawPlayerAction,
} from './identity-block-actions';

import type { StatusState } from './status-fields';
import type { cancelRequestToDo as CancelRequestToDo } from '@/lib/backtests';
import type { Database } from '@/lib/db';
import type { reprefilterForPlayer as ReprefilterForPlayer } from '@/lib/detection';

const { requireSession, refresh, cancelRequestToDo, realCancellation, reprefilterForPlayer } =
  vi.hoisted(() => ({
    requireSession: vi.fn(),
    refresh: vi.fn(),
    cancelRequestToDo: vi.fn<typeof CancelRequestToDo>(),
    // The real cancellation, which a test runs before it makes the step fail.
    realCancellation: { run: undefined as typeof CancelRequestToDo | undefined },
    reprefilterForPlayer: vi.fn<typeof ReprefilterForPlayer>(),
  }));
// The real re-prefilter, watched, so that a test sees what was asked and can make it refuse.
vi.mock(import('@/lib/detection'), async (importOriginal) => {
  const actual = await importOriginal();
  reprefilterForPlayer.mockImplementation(actual.reprefilterForPlayer);
  return { ...actual, reprefilterForPlayer };
});
// The real cancellation, watched, so that a test sees whether the withdrawal called it.
vi.mock(import('@/lib/backtests'), async (importOriginal) => {
  const actual = await importOriginal();
  cancelRequestToDo.mockImplementation(actual.cancelRequestToDo);
  realCancellation.run = actual.cancelRequestToDo;
  return { ...actual, cancelRequestToDo };
});
vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession,
}));
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh,
}));

/** What `redirect()` throws in these tests: the address it sends the device to. */
class Redirected extends Error {
  readonly to: string;

  constructor(to: string) {
    super(`Redirected to ${to}`);
    this.to = to;
  }
}

vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));

// Wednesday 25 November 2026, 10:30 Paris time.
const AT = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const SESSION = {
  ok: true,
  value: { id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' },
} as const;
const UNKNOWN_PLAYER = '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b';
const NO_REASON = '';
const STATUS_CHANGED = 'Status changed';
const YESTERDAY = new Date(AT - 86_400_000);
const NOT_SAVED = 'The app cannot change his status right now: try again in a few minutes.';
const ORRIN = 'Orrin Thistlewood';

/**
 * A database of the test's own at a fixed instant, served by `serveTestDatabase` as the
 * process database, which `transaction()` of `@/lib/db` opens, so that the actions run in a
 * real transaction.
 */
async function servedDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  onTestFinished(serveTestDatabase(database));
  return database.db;
}

/** A backtest request to do for `playerId`, asking the media storm, whose type it first writes. */
async function requestToDo(db: Database, playerId: string) {
  await insertEventType(db);
  return insertRequest(db, { playerId });
}

/** The form of a status change, with `reason`, or none. */
function formWith(reason: string): FormData {
  const formData = new FormData();
  formData.append('reason', reason);
  return formData;
}

/** The state of a form that showed version `version` of the player. */
const shown = (version: number): StatusState => ({ status: 'idle', version });

/** The player's status and version, as stored. */
async function storedPlayer(db: Database, playerId: string) {
  const [row] = await db
    .select({ status: followedPlayers.status, version: followedPlayers.rowVersion })
    .from(followedPlayers)
    .where(eq(followedPlayers.id, playerId));
  return row;
}

/** The player's status changes, oldest first: from, to and reason. */
async function statusChanges(db: Database, playerId: string) {
  return db
    .select({
      from: playerStatusChanges.fromStatus,
      to: playerStatusChanges.toStatus,
      reason: playerStatusChanges.reason,
    })
    .from(playerStatusChanges)
    .where(eq(playerStatusChanges.playerId, playerId))
    .orderBy(playerStatusChanges.id);
}

/** A request's status, its cancellation instant and its reason code. */
async function storedRequest(db: Database, requestId: number) {
  const [row] = await db
    .select({
      status: backtestRequests.status,
      canceledAt: backtestRequests.canceledAt,
      reason: backtestRequests.cancellationReasonCode,
    })
    .from(backtestRequests)
    .where(eq(backtestRequests.id, requestId));
  return row;
}

/** The actions loaded afresh under the lot switch at `lot`, which is read once. */
async function actionsAt(lot: '1' | '2') {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_LOT', lot);
  return import('./identity-block-actions');
}

/** A paused player, and an article that cites him, left not relevant the day before. */
async function pausedAndCited(db: Database) {
  const player = await insertUnmappedPlayer(db, { displayName: ORRIN, status: 'paused' });
  const source = await insertPressSource(db);
  const article = await insertArticle(db, {
    pressSourceId: source.id,
    overrides: {
      title: `${ORRIN} returns`,
      processingStatus: 'not_relevant',
      notRelevantReasons: ['no_followed_player'],
      retentionClockStartedAt: YESTERDAY,
      retainedPublishedAt: YESTERDAY,
      firstCollectedAt: YESTERDAY,
    },
  });
  return { player, articleId: article.id };
}

/** The parts of the article `articleId`, by their player and state. */
async function partsOf(db: Database, articleId: number) {
  return db
    .select({
      playerId: articleParts.playerId,
      status: articleParts.status,
      queueEntryKind: articleParts.queueEntryKind,
    })
    .from(articleParts)
    .where(eq(articleParts.articleId, articleId));
}

describe('the status actions of the player page', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    requireSession.mockReset();
    requireSession.mockResolvedValue(SESSION);
    refresh.mockReset();
    cancelRequestToDo.mockClear();
    reprefilterForPlayer.mockClear();
  });

  it('[JOU-20] [DET-07] while Lot 2 is active, a reactivation queues for him the recent article left not relevant that cites him', async () => {
    const db = await servedDatabase();
    const { player, articleId } = await pausedAndCited(db);
    const actions = await actionsAt('2');

    const state = await actions.reactivatePlayerAction(
      player.id,
      shown(player.rowVersion),
      formWith(NO_REASON),
    );

    expect(state).toMatchObject({ status: 'succeeded' });
    expect(reprefilterForPlayer.mock.calls.map((call) => call.slice(1))).toStrictEqual([
      [player.id],
    ]);
    await expect(partsOf(db, articleId)).resolves.toStrictEqual([
      { playerId: player.id, status: 'pending', queueEntryKind: 'automatic_reclassification' },
    ]);
  });

  it('[JOU-20] [DET-07] while Lot 1 is active, a reactivation reads nothing again, on an article that cites him', async () => {
    const db = await servedDatabase();
    const { player, articleId } = await pausedAndCited(db);
    const actions = await actionsAt('1');

    const state = await actions.reactivatePlayerAction(
      player.id,
      shown(player.rowVersion),
      formWith(NO_REASON),
    );

    expect(state).toMatchObject({ status: 'succeeded' });
    expect(reprefilterForPlayer).toHaveBeenCalledTimes(0);
    await expect(partsOf(db, articleId)).resolves.toStrictEqual([]);
  });

  it('[JOU-20] [DET-07] rolls the reactivation back when the re-prefilter refuses, with the sentence of a save that cannot be made: status and history unchanged', async () => {
    const db = await servedDatabase();
    const { player } = await pausedAndCited(db);
    const history = await statusChanges(db, player.id);
    reprefilterForPlayer.mockResolvedValueOnce(err('article_not_found'));
    const actions = await actionsAt('2');

    const state = await actions.reactivatePlayerAction(
      player.id,
      shown(player.rowVersion),
      formWith(NO_REASON),
    );

    expect(state).toStrictEqual({
      status: 'failed',
      message: NOT_SAVED,
      fieldErrors: {},
      version: player.rowVersion,
    });
    expect(refresh).toHaveBeenCalledTimes(0);
    await expect(storedPlayer(db, player.id)).resolves.toStrictEqual({
      status: 'paused',
      version: player.rowVersion,
    });
    await expect(statusChanges(db, player.id)).resolves.toStrictEqual(history);
  });

  it('[JOU-05] [JOU-20] while Lot 2 is active, a refused reactivation stays refused and reads nothing again', async () => {
    const db = await servedDatabase();
    const player = await insertPlayer(db);
    const actions = await actionsAt('2');

    const state = await actions.reactivatePlayerAction(
      player.id,
      shown(player.rowVersion),
      formWith(NO_REASON),
    );

    expect(state).toMatchObject({ status: 'failed' });
    expect(reprefilterForPlayer).toHaveBeenCalledTimes(0);
  });

  it('[JOU-27] [JOU-15] [CL-JOU-12] pauses an active player with the reason chosen, then refreshes the page', async () => {
    const db = await servedDatabase();
    const player = await insertPlayer(db);

    const state = await pausePlayerAction(
      player.id,
      shown(player.rowVersion),
      formWith('prolonged_absence'),
    );

    expect(state).toStrictEqual({
      status: 'succeeded',
      message: STATUS_CHANGED,
      version: player.rowVersion,
    });
    expect(requireSession).toHaveBeenCalledWith(`/players/${player.id}`);
    expect(refresh).toHaveBeenCalledOnce();
    await expect(storedPlayer(db, player.id)).resolves.toStrictEqual({
      status: 'paused',
      version: player.rowVersion + 1,
    });
    await expect(statusChanges(db, player.id)).resolves.toStrictEqual([
      { from: 'active', to: 'paused', reason: 'prolonged_absence' },
    ]);
  });

  it('[CL-JOU-12] requires no reason: a change without one stores none', async () => {
    const db = await servedDatabase();
    const player = await insertPlayer(db);

    await pausePlayerAction(player.id, shown(player.rowVersion), formWith(NO_REASON));

    await expect(statusChanges(db, player.id)).resolves.toStrictEqual([
      { from: 'active', to: 'paused', reason: null },
    ]);
  });

  it('[CL-JOU-12] refuses a reason outside the closed list, which no form of the page posts', async () => {
    const db = await servedDatabase();
    const player = await insertPlayer(db);

    await expect(
      pausePlayerAction(player.id, shown(player.rowVersion), formWith('bored')),
    ).rejects.toBeInstanceOf(ZodError);
    await expect(statusChanges(db, player.id)).resolves.toStrictEqual([]);
  });

  it('[CA-JOU-12] [CA-BKT-09] [JOU-19] [BKT-14] withdraws a player in one transaction that cancels his request to do as "player withdrawn", after which no new request can be created for him', async () => {
    const db = await servedDatabase();
    const player = await insertPlayer(db);
    const request = await requestToDo(db, player.id);

    const state = await withdrawPlayerAction(
      player.id,
      shown(player.rowVersion),
      formWith('end_of_career'),
    );

    expect(state).toStrictEqual({
      status: 'succeeded',
      message: STATUS_CHANGED,
      version: player.rowVersion,
    });
    await expect(
      Promise.all([
        storedPlayer(db, player.id),
        statusChanges(db, player.id),
        storedRequest(db, request.id),
      ]),
    ).resolves.toStrictEqual([
      { status: 'withdrawn', version: player.rowVersion + 1 },
      [{ from: 'active', to: 'withdrawn', reason: 'end_of_career' }],
      { status: 'canceled', canceledAt: new Date(AT), reason: 'player_withdrawn' },
    ]);
    expect(cancelRequestToDo).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      player.id,
      'player_withdrawn',
    );
    await expect(db.transaction(async (tx) => createRequest(tx, player.id))).resolves.toStrictEqual(
      { ok: false, error: 'player_withdrawn' },
    );
  });

  it('[CA-JOU-12] [CA-BKT-09] [JOU-19] rolls the whole withdrawal back when the cancellation of his request fails after it ran: he stays active at his version, with no status change, and his request stays to do', async () => {
    const db = await servedDatabase();
    const player = await insertPlayer(db);
    const request = await requestToDo(db, player.id);
    const failure = new Error('The cancellation failed after its writes.');
    cancelRequestToDo.mockImplementationOnce(async (tx, playerId, reason) => {
      await realCancellation.run?.(tx, playerId, reason);
      throw failure;
    });

    await expect(
      withdrawPlayerAction(player.id, shown(player.rowVersion), formWith('end_of_career')),
    ).rejects.toBe(failure);

    expect(cancelRequestToDo).toHaveBeenCalledOnce();
    expect(refresh).not.toHaveBeenCalled();
    await expect(
      Promise.all([
        storedPlayer(db, player.id),
        statusChanges(db, player.id),
        storedRequest(db, request.id),
      ]),
    ).resolves.toStrictEqual([
      { status: 'active', version: player.rowVersion },
      [],
      { status: 'to_do', canceledAt: null, reason: null },
    ]);
  });

  it.each([
    { verb: 'pauses', status: 'active', action: pausePlayerAction, after: 'paused' },
    { verb: 'reactivates', status: 'paused', action: reactivatePlayerAction, after: 'active' },
  ] as const)(
    '[JOU-17] [BKT-14] $verb a player and leaves his request to do as it is',
    async ({ status, action, after }) => {
      const db = await servedDatabase();
      const player = await insertUnmappedPlayer(db, { displayName: 'Orrin Thistlewood', status });
      const request = await requestToDo(db, player.id);

      const state = await action(player.id, shown(player.rowVersion), formWith(NO_REASON));

      expect(state).toMatchObject({ status: 'succeeded' });
      await expect(storedPlayer(db, player.id)).resolves.toMatchObject({ status: after });
      expect(cancelRequestToDo).not.toHaveBeenCalled();
      await expect(storedRequest(db, request.id)).resolves.toStrictEqual({
        status: 'to_do',
        canceledAt: null,
        reason: null,
      });
    },
  );

  it('[JOU-15] [BKT-14] refuses to withdraw a withdrawn player and cancels nothing: his request to do stays', async () => {
    const db = await servedDatabase();
    const player = await insertPlayer(db, { overrides: { status: 'withdrawn' } });
    const request = await requestToDo(db, player.id);

    const state = await withdrawPlayerAction(
      player.id,
      shown(player.rowVersion),
      formWith(NO_REASON),
    );

    expect(state).toStrictEqual({
      status: 'failed',
      message: 'His status no longer allows this change: reload the page to see what it allows.',
      fieldErrors: {},
      version: player.rowVersion,
    });
    expect(refresh).not.toHaveBeenCalled();
    expect(cancelRequestToDo).not.toHaveBeenCalled();
    await expect(storedRequest(db, request.id)).resolves.toStrictEqual({
      status: 'to_do',
      canceledAt: null,
      reason: null,
    });
  });

  it('[CL-IHM-18] refuses a withdrawal sent with an older version, cancels nothing, and answers the player as he now stands, whose version the next submission sends', async () => {
    const db = await servedDatabase();
    const player = await insertUnmappedPlayer(db, {
      displayName: 'Orrin Thistlewood',
      status: 'paused',
    });
    const request = await requestToDo(db, player.id);
    const older = shown(player.rowVersion - 1);

    const refused = await withdrawPlayerAction(player.id, older, formWith('left_nba'));

    expect(refused).toMatchObject({
      status: 'changed_elsewhere',
      message:
        'This changed on another device or in a scheduled task. Your input is kept below: compare it with the current version, then save again.',
      current: { id: player.id, displayName: 'Orrin Thistlewood', status: 'paused' },
      version: player.rowVersion,
    });
    expect(refresh).not.toHaveBeenCalled();
    await expect(storedRequest(db, request.id)).resolves.toMatchObject({ status: 'to_do' });

    const applied = await withdrawPlayerAction(player.id, refused, formWith('left_nba'));

    expect(applied).toMatchObject({ status: 'succeeded' });
    await expect(storedRequest(db, request.id)).resolves.toMatchObject({ status: 'canceled' });
  });

  it('[JOU-15] [JOU-20] [CL-JOU-12] reactivates a paused player with the reason chosen', async () => {
    const db = await servedDatabase();
    const player = await insertUnmappedPlayer(db, {
      displayName: 'Orrin Thistlewood',
      status: 'paused',
    });

    const state = await reactivatePlayerAction(
      player.id,
      shown(player.rowVersion),
      formWith('other'),
    );

    expect(state).toMatchObject({ status: 'succeeded', message: STATUS_CHANGED });
    expect(refresh).toHaveBeenCalledOnce();
    await expect(statusChanges(db, player.id)).resolves.toStrictEqual([
      { from: 'active', to: 'paused', reason: null },
      { from: 'paused', to: 'active', reason: 'other' },
    ]);
  });

  it('[JOU-05] [JOU-20] refuses a reactivation beyond the maximum, naming it and the three ways out', async () => {
    const db = await servedDatabase();
    await insertPlayer(db);
    const player = await insertUnmappedPlayer(db, {
      displayName: 'Orrin Thistlewood',
      status: 'paused',
    });
    // The maximum may go below the indicative minimum only once that minimum is lowered.
    await setOwnerParam(db, 'players.indicativeMin', 0);
    await setOwnerParam(db, 'players.maxActive', 1);

    const state = await reactivatePlayerAction(
      player.id,
      shown(player.rowVersion),
      formWith(NO_REASON),
    );

    expect(state).toStrictEqual({
      status: 'failed',
      message:
        'The list already has 1 active player, the maximum: pause or withdraw an active player, or raise the maximum in the settings, knowing that more players use more quota.',
      fieldErrors: {},
      version: player.rowVersion,
    });
    expect(refresh).not.toHaveBeenCalled();
    await expect(storedPlayer(db, player.id)).resolves.toMatchObject({ status: 'paused' });
  });

  it('[CL-IHM-19] answers that a player who no longer exists no longer exists', async () => {
    await servedDatabase();

    await expect(
      pausePlayerAction(UNKNOWN_PLAYER, shown(1), formWith(NO_REASON)),
    ).resolves.toStrictEqual({
      status: 'failed',
      message: 'This item no longer exists',
      fieldErrors: {},
      version: 1,
    });
  });

  it.each([
    ['log-in', '/log-in?next=%2Fplayers'],
    ['choose-password', '/choose-password'],
  ] as const)(
    '[TRV-58] sends a device without an open session to %s, and changes nothing',
    async (kind, redirectTo) => {
      const db = await servedDatabase();
      const player = await insertPlayer(db);
      requireSession.mockResolvedValue({ ok: false, error: { kind, redirect: redirectTo } });

      await expect(
        pausePlayerAction(player.id, shown(player.rowVersion), formWith(NO_REASON)),
      ).rejects.toMatchObject({ to: redirectTo });
      await expect(storedPlayer(db, player.id)).resolves.toMatchObject({ status: 'active' });
    },
  );

  it('[TRV-58] fails, changing nothing, on a server that cannot check sessions', async () => {
    const db = await servedDatabase();
    const player = await insertPlayer(db);
    requireSession.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(
      withdrawPlayerAction(player.id, shown(player.rowVersion), formWith(NO_REASON)),
    ).rejects.toThrow('The server cannot check sessions: database-not-configured.');
    await expect(storedPlayer(db, player.id)).resolves.toMatchObject({ status: 'active' });
  });
});
