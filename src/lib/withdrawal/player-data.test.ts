import { eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';

import { processDerivations } from '@/lib/calendar-events';
import {
  calendarDerivationRequests,
  createTestDatabase,
  events,
  fetchQueueItems,
  followedPlayers,
  recalculationJobs,
  signalRollbacksAsAnotherCopy,
  statsSourceMappings,
  taskRuns,
} from '@/lib/db';
import { withdrawnEventCount } from '@/lib/events';
import { processFetchQueue } from '@/lib/games';
import { snapshotCalculationParams } from '@/lib/params';
import { reactivate, withdraw } from '@/lib/players';
import { changedElsewhere, err, ok } from '@/lib/result';
import { processRecalculationJobs } from '@/lib/sensitivity';
import { createFakeStatsSource } from '@/lib/stats-source';
import { applySeed, DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { eraseWithScope } from './erase-scope';
import { deletePlayerData, deletePlayerDataWith } from './player-data';
import {
  changedBy,
  contentOf,
  eventsLeft,
  hasEnded,
  linesOf,
  recalculationsIn,
  shown,
} from './player-test-support';
import { eraseEventWithScope } from './withdraw';

import type { EventErasure, PlayerEraser } from './erase-player';
import type { UnreadSentMessage } from './erase-scope';
import type { DeletionOutcome, SentMessage } from './event-lists';
import type { PlayerDeletionRun, PlayerTelegramDeletion } from './player-data';
import type { Database, Transaction } from '@/lib/db';
import type { DeleteRowsRefusal, PlayerDetail } from '@/lib/players';
import type { StatsSource, StatsSourceAccess } from '@/lib/stats-source';

// The recalculation reads the first covered season through the statistics source: the fake.
vi.mock(import('@/lib/stats-source'), async (importOriginal) => {
  const original = await importOriginal();
  const access = (): StatsSourceAccess => ({ ok: true, source: original.fakeStatsSource() });
  return { ...original, statsSource: vi.fn(access) };
});

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const LATER = toEpochMs(AT + MINUTE_MS);
const INSTANCE = 'own-player-to-delete';
const KEY = '188785e9f1';
const OTHER_KEY = 'd97933a0b4';
const EVENTS_OF_AN_INSTANCE = 2;
const GONE_ID = '0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9fff';
const NOTHING_DELETED: DeletionOutcome = { deletedCount: 0, refused: [], unreachable: [] };
const UNREAD: UnreadSentMessage = { kind: 'unread_sent_message' };
const NO_LISTS: PlayerDeletionRun = {
  playerErasers: [],
  telegramDeletions: [],
  eraseEvent: eraseEventWithScope,
};

const withPlayerId = z.object({ id: z.string() });
const ownSchema = z.object({ player: withPlayerId });

/** A message sent `messageId` minutes before the clock, about the player. */
const sentMessage = (messageId: number, isDigest = false): SentMessage => ({
  messageId,
  chatId: 5_550_001,
  telegramMessageId: 9000 + messageId,
  sentAt: toEpochMs(AT - messageId * MINUTE_MS),
  isDigest,
});
const [FIRST, SECOND, THIRD] = [sentMessage(11), sentMessage(12, true), sentMessage(13)];
const left = ({ sentAt, isDigest }: SentMessage) => ({ sentAt, isDigest });

/** `value`, given after a turn of the event loop, as an asynchronous step gives it. */
async function later<T>(value: T): Promise<T> {
  await Promise.resolve();
  return value;
}

/** A step that stops with `failure` after a turn of the event loop. */
async function failingWith(failure: Error): Promise<never> {
  await Promise.resolve();
  throw failure;
}

/** A database of the test's own, on the clock AT. */
async function database(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const created = await createTestDatabase();
  onTestFinished(created.close);
  return created.db;
}

/** Writes the instance `key`, a paused player with two events in two cases. */
async function pausedPlayer(db: Database, key = KEY): Promise<string> {
  const seed = await applySeed(db, { scenarios: [INSTANCE], instance: key });
  return ownSchema.parse(seed.ok ? seed.value.written[INSTANCE] : seed.error).player.id;
}

/** The whole content of the database, every row of every table that its catalog lists. */
const linesIn = async (db: Database | Transaction) => linesOf(await contentOf(db));

/** A Telegram deletion that reads `sent`, gives `outcome`, and writes each call in `calls`. */
function telegram(
  calls: unknown[],
  sent: readonly SentMessage[],
  outcome: DeletionOutcome = NOTHING_DELETED,
): PlayerTelegramDeletion {
  let committed: Transaction | undefined;
  return {
    discardPending: async (tx, playerId) => {
      committed = tx;
      calls.push(['discard', playerId]);
      return later(sent);
    },
    deleteSent: async (_db, messages) => {
      const isOutside = committed !== undefined && (await hasEnded(committed));
      const ids = messages.map(({ messageId }) => messageId);
      calls.push(['delete', ids, isOutside]);
      return outcome;
    },
  };
}

/** The refusal of a player who is not withdrawn, which invites to withdraw them (CA-JOU-15). */
const notWithdrawn = (status: 'active' | 'paused') =>
  ({ kind: 'not_withdrawn', status, wayOut: 'withdraw_player' }) as const;

describe('the refusals of the deletion of a player’s data', () => {
  type Target = Readonly<{ playerId: string; expectedVersion: number }>;
  const GONE = { kind: 'no_longer_exists' } as const;

  /** The deletion of the paused player, from a screen `versionsBehind` versions late. */
  const from = async (db: Database, playerId: string, versionsBehind: number): Promise<Target> => {
    const { rowVersion } = await shown(db, playerId);
    return { playerId, expectedVersion: rowVersion - versionsBehind };
  };

  // Each case brings the paused player `playerId` where the refusal finds them.
  const REFUSED: readonly Readonly<{
    who: string;
    bring: (db: Database, playerId: string) => Promise<Target>;
    refusal: (player: PlayerDetail) => DeleteRowsRefusal;
  }>[] = [
    {
      who: '[CL-IHM-19] a player gone',
      bring: async () => later({ playerId: GONE_ID, expectedVersion: 1 }),
      refusal: () => GONE,
    },
    {
      who: '[CL-IHM-19] a malformed identifier',
      bring: async () => later({ playerId: 'not-an-identifier', expectedVersion: 1 }),
      refusal: () => GONE,
    },
    {
      who: '[CA-JOU-15] a paused player, inviting to withdraw them first,',
      bring: async (db, playerId) => from(db, playerId, 0),
      refusal: () => notWithdrawn('paused'),
    },
    {
      who: '[CA-JOU-15] a paused player at a stale version, with the same invitation,',
      bring: async (db, playerId) => from(db, playerId, 1),
      refusal: () => notWithdrawn('paused'),
    },
    {
      who: '[CA-JOU-15] an active player at a stale version, with the same invitation,',
      bring: async (db, playerId) => {
        await changedBy(db, playerId, reactivate);
        return from(db, playerId, 1);
      },
      refusal: () => notWithdrawn('active'),
    },
    {
      who: '[CL-IHM-18] a withdrawn player at a stale version, given as they stand,',
      bring: async (db, playerId) => {
        await changedBy(db, playerId, withdraw);
        return from(db, playerId, 1);
      },
      refusal: (player) => changedElsewhere(player),
    },
  ];

  it.each(REFUSED)(
    '[JOU-24] refuses, before the Telegram step and changing nothing: $who',
    { timeout: DATABASE_TEST_TIMEOUT_MS },
    async ({ bring, refusal }) => {
      const db = await database();
      const playerId = await pausedPlayer(db);
      const target = await bring(db, playerId);
      const before = await linesIn(db);
      const calls: unknown[] = [];

      const refused = await deletePlayerDataWith(db, target, {
        ...NO_LISTS,
        telegramDeletions: [telegram(calls, [FIRST])],
      });

      const player = await shown(db, playerId);
      expect([refused, calls]).toStrictEqual([err(refusal(player)), []]);
      expect(await linesIn(db)).toStrictEqual(before);
    },
  );
});

/** An eraser with nothing to erase. */
const accepting: PlayerEraser = async () => later(ok(undefined));

/** An event's erasure that comes after the deletion of its row, a bug. */
const deletingFirst: EventErasure = async (tx, eventId, variant) => {
  await tx.delete(events).where(eq(events.id, eventId));
  return eraseEventWithScope(tx, eventId, variant);
};

/** An eraser that deletes the player's row, a bug. */
const deletingThePlayer: PlayerEraser = async (tx, playerId) => {
  await tx.delete(followedPlayers).where(eq(followedPlayers.id, playerId));
  return ok(undefined);
};

describe('the deletion of a player’s data', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[JOU-24] [CA-JOU-15] refuses on the locked row a player whom the Telegram step’s time saw reactivated or changed, and erases nothing', async () => {
    const db = await database();
    const target = await changedBy(db, await pausedPlayer(db), withdraw);
    const { playerId } = target;
    const between: (readonly string[])[] = [];
    const meanwhile = (change: (tx: Transaction) => Promise<unknown>): PlayerTelegramDeletion => ({
      discardPending: async (tx) => {
        await change(tx);
        return [];
      },
      deleteSent: async (outside) => {
        between.push(await linesIn(outside));
        return NOTHING_DELETED;
      },
    });

    const reactivatedMeanwhile = await deletePlayerDataWith(db, target, {
      ...NO_LISTS,
      telegramDeletions: [meanwhile(async (tx) => changedBy(tx, playerId, reactivate))],
    });
    const again = await changedBy(db, playerId, withdraw);
    const changedMeanwhile = await deletePlayerDataWith(db, again, {
      ...NO_LISTS,
      telegramDeletions: [
        meanwhile(async (tx) => {
          const changed = { rowVersion: again.expectedVersion + 1 };
          await tx.update(followedPlayers).set(changed).where(eq(followedPlayers.id, playerId));
        }),
      ],
    });

    const player = await shown(db, playerId);
    expect({ reactivatedMeanwhile, changedMeanwhile }).toStrictEqual({
      reactivatedMeanwhile: err(notWithdrawn('active')),
      changedMeanwhile: err(changedElsewhere(player)),
    });
    expect(between).toHaveLength(2);
    expect(await linesIn(db)).toStrictEqual(between[1]);
    await expect(eventsLeft(db, playerId)).resolves.toBe(EVENTS_OF_AN_INSTANCE);
  });

  it('[JOU-24] [CL-JOU-07] refuses a second deletion of the same player as one who is gone, and the counter does not move', async () => {
    const db = await database();
    const { playerId, expectedVersion } = await changedBy(db, await pausedPlayer(db), withdraw);

    const first = await deletePlayerData(db, playerId, expectedVersion);
    const after = await linesIn(db);
    const second = await deletePlayerData(db, playerId, expectedVersion);

    expect({ first, second, counter: await withdrawnEventCount(db) }).toStrictEqual({
      first: ok(NOTHING_DELETED),
      second: err({ kind: 'no_longer_exists' }),
      counter: EVENTS_OF_AN_INSTANCE,
    });
    expect(await linesIn(db)).toStrictEqual(after);
  });

  it('[CA-JOU-16] [CL-TEL-09] runs each Telegram deletion, committed step then requests outside it, before the erasure, whose erasers run in order with every sent message read', async () => {
    const db = await database();
    const target = await changedBy(db, await pausedPlayer(db), withdraw);
    const calls: unknown[] = [];
    const eraser =
      (name: string): PlayerEraser =>
      async (tx, playerId, sentMessageIds) => {
        calls.push([name, playerId, sentMessageIds, await eventsLeft(tx, playerId)]);
        return ok(undefined);
      };
    const eraseEvent: EventErasure = async (tx, eventId, variant) => {
      calls.push(variant);
      return eraseEventWithScope(tx, eventId, variant);
    };

    const deleted = await deletePlayerDataWith(db, target, {
      playerErasers: [eraser('first'), eraser('second')],
      telegramDeletions: [
        telegram(calls, [FIRST, SECOND], {
          ...NOTHING_DELETED,
          deletedCount: 1,
          refused: [left(SECOND)],
        }),
        telegram(calls, [THIRD], { ...NOTHING_DELETED, unreachable: [left(THIRD)] }),
      ],
      eraseEvent,
    });

    const variant = { kind: 'player_deletion', sentMessageIds: [11, 12, 13] };
    expect(deleted).toStrictEqual(
      ok({ deletedCount: 1, refused: [left(SECOND)], unreachable: [left(THIRD)] }),
    );
    expect(calls).toStrictEqual([
      ['discard', target.playerId],
      ['delete', [11, 12], true],
      ['discard', target.playerId],
      ['delete', [13], true],
      variant,
      variant,
      ['first', target.playerId, [11, 12, 13], 0],
      ['second', target.playerId, [11, 12, 13], 0],
    ]);
  });

  it('[CA-JOU-16] leaves everything as it was when an eraser throws once the player’s events are erased', async () => {
    const db = await database();
    const target = await changedBy(db, await pausedPlayer(db), withdraw);
    const before = await linesIn(db);
    const seen: number[] = [];
    const throwing: PlayerEraser = async (tx, playerId) => {
      seen.push(await eventsLeft(tx, playerId));
      return failingWith(new Error('The eraser stopped.'));
    };

    await expect(
      deletePlayerDataWith(db, target, { ...NO_LISTS, playerErasers: [throwing] }),
    ).rejects.toThrow('The eraser stopped.');

    expect(seen).toStrictEqual([0]);
    expect(await linesIn(db)).toStrictEqual(before);
  });

  it('[CA-JOU-16] throws, and writes nothing, when an eraser deletes a row that the erasure has locked', async () => {
    const db = await database();
    const target = await changedBy(db, await pausedPlayer(db), withdraw);
    const before = await linesIn(db);
    await expect(
      deletePlayerDataWith(db, target, { ...NO_LISTS, eraseEvent: deletingFirst }),
    ).rejects.toThrow(/^The locked event \d+ of a player to erase is gone\.$/u);
    await expect(
      deletePlayerDataWith(db, target, { ...NO_LISTS, playerErasers: [deletingThePlayer] }),
    ).rejects.toThrow('The locked row of a player to erase was refused: no_longer_exists.');

    expect(await linesIn(db)).toStrictEqual(before);
  });

  // The refusal of the second event's eraser, once the first event is erased, and that of
  // a player eraser, once all of them are. Each stops the test at a third erasure.
  const REFUSING = ['an event eraser', 'a player eraser'] as const;

  it.each(REFUSING)(
    '[CL-TEL-09] [CA-JOU-16] rolls the whole erasure back when %s finds an unread sent message, then starts again at the committed step, and the counter grows once',
    async (refusing) => {
      const db = await database();
      const target = await changedBy(db, await pausedPlayer(db), withdraw);
      const before = await linesIn(db);
      const states: (readonly string[])[] = [];
      const given: (readonly number[] | null)[] = [];
      const compare = async (sentMessageIds: readonly number[] | null) => {
        given.push(sentMessageIds);
        if (given.length > 2) {
          return failingWith(new Error('Erased a third time.'));
        }
        return later(given.length === 1 ? err(UNREAD) : ok(undefined));
      };
      const notifications: PlayerTelegramDeletion = {
        discardPending: async (tx) => {
          states.push(await linesIn(tx));
          return states.length === 1 ? [FIRST] : [FIRST, SECOND];
        },
        deleteSent: async (_db, sent) => later({ ...NOTHING_DELETED, deletedCount: sent.length }),
      };
      const eraseEvent: EventErasure = async (tx, eventId, variant) =>
        eraseWithScope(tx, eventId, {
          variant,
          erasers: [
            async (eraserTx, _id, ids) =>
              (await eventsLeft(eraserTx, target.playerId)) === 1 ? compare(ids) : ok(undefined),
          ],
        });

      signalRollbacksAsAnotherCopy(db);
      const deleted = await deletePlayerDataWith(db, target, {
        telegramDeletions: [notifications],
        playerErasers:
          refusing === 'a player eraser' ? [async (_tx, _id, ids) => compare(ids)] : [],
        eraseEvent: refusing === 'an event eraser' ? eraseEvent : eraseEventWithScope,
      });

      expect({ deleted, given, counter: await withdrawnEventCount(db) }).toStrictEqual({
        deleted: ok({ ...NOTHING_DELETED, deletedCount: 2 }),
        given: [[11], [11, 12]],
        counter: EVENTS_OF_AN_INSTANCE,
      });
      expect(states).toStrictEqual([before, before]);
    },
  );

  it('[CA-JOU-16] throws the driver’s error, not the refusal, when the rollback of a refused erasure ends in another error', async () => {
    const db = await database();
    const target = await changedBy(db, await pausedPlayer(db), withdraw);
    let round = 0;
    const refusing: PlayerEraser = async (tx) => {
      round += 1;
      if (round > 1) {
        return failingWith(new Error('Erased a second time.'));
      }
      vi.spyOn(tx, 'rollback').mockImplementation(() => {
        throw new Error('Connection lost');
      });
      return later(err(UNREAD));
    };

    await expect(
      deletePlayerDataWith(db, target, { ...NO_LISTS, playerErasers: [refusing] }),
    ).rejects.toThrow('Connection lost');
  });

  it.each([
    { lot: '1', given: 0 },
    { lot: '2', given: 1 },
  ])(
    '[CL-TEL-09] gives $given entry of each list while the lot is $lot',
    async ({ lot, given }) => {
      vi.stubEnv('EGOSCOPE_LOT', lot);
      vi.resetModules();
      const { listsInForce } = await import('./player-data');
      const lists = listsInForce({
        playerErasers: [accepting],
        telegramDeletions: [telegram([], [])],
      });

      expect([lists.playerErasers.length, lists.telegramDeletions.length]).toStrictEqual([
        given,
        given,
      ]);
    },
  );
});

/** A database where the player of the lower identifier is withdrawn, and the other listed by the source. */
async function twoPlayers(db: Database) {
  const ids = [await pausedPlayer(db), await pausedPlayer(db, OTHER_KEY)];
  const [lower = '', higher = ''] = ids.toSorted((a, b) => Number(a > b) - Number(a < b));
  await changedBy(db, higher, reactivate);
  await db
    .update(statsSourceMappings)
    .set({ sourcePlayerRef: 'p01' })
    .where(eq(statsSourceMappings.playerId, higher));
  const [mapping] = await db
    .select({ ref: statsSourceMappings.sourcePlayerRef })
    .from(statsSourceMappings)
    .where(eq(statsSourceMappings.playerId, lower));
  return { target: await changedBy(db, lower, withdraw), other: higher, ref: mapping?.ref ?? '' };
}

/** The three jobs in progress whose resume place names the player `playerId`, of source reference `ref`. */
async function jobsAfter(db: Database, playerId: string, ref: string): Promise<void> {
  await db.insert(recalculationJobs).values({
    scope: 'full',
    cause: 'parameter_change',
    status: 'running',
    startedAt: new Date(AT),
    parameterSnapshotId: await snapshotCalculationParams(db),
    progressCursor: JSON.stringify({
      phase: 'players',
      after: playerId,
      trendTypes: null,
      profileCount: 1,
    }),
  });
  await db.insert(calendarDerivationRequests).values({
    kind: 'regular',
    cause: 'statistics_update',
    followsOwnerChange: false,
    leaseExpiresAt: new Date(AT - MINUTE_MS),
    progressCursor: playerId,
  });
  await db.insert(fetchQueueItems).values({
    statsSource: 'sportsdataverse_espn',
    kind: 'player_records',
    priority: 3,
    requestedAt: new Date(AT),
    nextAttemptAt: new Date(AT),
    cursor: JSON.stringify([ref]),
  });
}

describe('the jobs in progress', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[JOU-24] [CL-JOU-06] end without failing after the deletion of the player whom their resume place names, and go on with the other player alone', async () => {
    const db = await database();
    const { target, other, ref } = await twoPlayers(db);
    await jobsAfter(db, target.playerId, ref);
    const runs = await db
      .insert(taskRuns)
      .values({
        taskKey: 'statistics-fetch',
        trigger: 'scheduled',
        dueAt: new Date(AT),
        startedAt: new Date(AT),
        passId: '5b0e2c4d-8a17-4f36-9c21-3d7e6a9f0b58',
      })
      .returning({ id: taskRuns.id });
    const taskRunId = runs[0]?.id ?? 0;
    const asked: unknown[] = [];
    const fake = createFakeStatsSource();
    const source: StatsSource = {
      ...fake,
      getPlayerRecords: async (ctx, request) => {
        asked.push(request.players);
        // A unit that never settles would ask again and again.
        return asked.length > 3
          ? failingWith(new Error('Asked again and again.'))
          : fake.getPlayerRecords(ctx, request);
      },
    };
    const deadline = toEpochMs(LATER + DAY_MS);
    const quiet = async () => later(ok(undefined));

    const deleted = await deletePlayerData(db, target.playerId, target.expectedVersion);
    // A mapping or a request as recent as the read keeps the unit (games-and-statistics §1.9).
    onTestFinished(installFakeClock(fixedClock(LATER)));
    const fetched = await processFetchQueue(
      { db, source, deadline, signal: AbortSignal.timeout(MINUTE_MS), taskRunId },
      { onCasesChanged: quiet, onTeamHistoryChanged: quiet, onHistoryStored: quiet },
    );
    const derived = await processDerivations({ db, deadline, taskRunId }, quiet);
    const recalculated = await processRecalculationJobs({ db, budget: { endsAt: deadline } }, []);

    expect({ deleted, fetched, derived, recalculated, asked }).toStrictEqual({
      deleted: ok(NOTHING_DELETED),
      fetched: ok({ processed: 1, drained: true }),
      derived: ok({ kind: 'done', waits: 0, refusedTexts: 0 }),
      recalculated: ok({ kind: 'done' }),
      asked: [['p01']],
    });
    const [player] = await db.select().from(followedPlayers);
    // The other player has a profile of each of their two types. The deletion's own job writes them
    // too, so only the count of the resumed job, one before it resumed, shows that it did as well.
    const { profiles, ended } = await recalculationsIn(db);
    expect({ derivedAt: player?.lastCalendarDerivationAt, profiles, ended }).toStrictEqual({
      derivedAt: new Date(LATER),
      profiles: [{ playerId: other, computedAt: new Date(LATER) }],
      ended: ['parameter_change: 3', 'recalculation: 2'],
    });
    expect([
      await db.select().from(recalculationJobs),
      await db.select().from(calendarDerivationRequests),
      await db.select().from(fetchQueueItems),
    ]).toStrictEqual([[], [], []]);
  });
});
