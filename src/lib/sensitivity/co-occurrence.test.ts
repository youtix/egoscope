import { beforeEach, describe, expect, it } from 'vitest';

import { cases, createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertPlayer,
  MEDIA_STORM,
  playerWithEveryStatus,
  profiledPlayer,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { coOccurringTypeIds } from './co-occurrence';

import type { Database, Transaction } from '@/lib/db';
import type { CaseId } from '@/lib/stats-engine';
import type { PlayerWithEveryStatus } from '@/lib/testing';

const START = toEpochMs(Date.UTC(2026, 10, 25, 9));
const ARENA = 'arena-rumor';
const TRADE = 'trade-rumor';
const WITHDRAWN = 'withdrawn-rumor';
const OTHER_WITHDRAWN = 'withdrawn-chatter';
const PROPOSED = 'proposed-rumor';
const REJECTED = 'rejected-rumor';
/** An identifier that names no case: the identity of the table starts at 1. */
const NO_CASE: CaseId = 0;

/**
 * Notes in `statements`, in order, the text and parameters of every statement that `tx`
 * sends from now on, as the query logger of its session receives them.
 */
function recordStatements(tx: Transaction, statements: string[]): void {
  Object.assign(tx._.session, {
    logger: {
      logQuery: (query: string, params: readonly unknown[]) => {
        statements.push(`${query} ${JSON.stringify(params)}`);
      },
    },
  });
}

describe('the types that cases co-occur with', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let world: PlayerWithEveryStatus;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(START));
    world = await playerWithEveryStatus(db, await profiledPlayer(db));
    for (const id of [ARENA, TRADE]) {
      await insertEventType(db, { id, name: id });
    }
    for (const id of [WITHDRAWN, OTHER_WITHDRAWN]) {
      await insertEventType(db, {
        id,
        name: id,
        status: 'withdrawn',
        withdrawalReasonKind: 'split_into',
      });
    }
    await insertEventType(db, { id: PROPOSED, name: PROPOSED, status: 'proposed' });
    await insertEventType(db, {
      id: REJECTED,
      name: REJECTED,
      status: 'rejected',
      rejectionReason: 'out_of_scope',
    });
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The id of the profiled player's valid case `index`, each on a game of its own. */
  function validCase(index: number): Readonly<{ id: CaseId; gameId: number }> {
    const row = world.profiled.cases.at(index);
    const gameId = row?.measuredGameId ?? undefined;
    if (row === undefined || gameId === undefined) {
      throw new Error(`The valid case ${String(index)}`);
    }
    return { id: row.id, gameId };
  }

  /** Stores a case of `eventTypeId` that awaits the statistics of `gameId`, or no game, and gives its id. */
  async function addCase(
    eventTypeId: string,
    gameId: number | null,
    playerId: string = world.profiled.player.id,
  ): Promise<CaseId> {
    const [added] = await db
      .insert(cases)
      .values({
        playerId,
        eventTypeId,
        origin: 'historical',
        status: 'awaiting_game',
        statusReason: gameId === null ? 'dating_to_verify' : 'statistics_pending',
        referenceInstantOrigin: 'known_in_advance',
        measuredGameId: gameId,
      })
      .returning({ id: cases.id });
    if (added === undefined) {
      throw new Error(`The case of ${eventTypeId}`);
    }
    return added.id;
  }

  /** What the map holds, in the order of its keys. */
  async function read(ids: readonly CaseId[]) {
    const typeIds = await coOccurringTypeIds(db, ids);
    return [...typeIds];
  }

  it('[SEN-06] [CL-SEN-06] gives each of two cases of the player on one game, both of validated types, the type of the other', async () => {
    const { id, gameId } = validCase(0);
    const arena = await addCase(ARENA, gameId);

    await expect(read([id, arena])).resolves.toStrictEqual([
      [id, [ARENA]],
      [arena, [MEDIA_STORM]],
    ]);
  });

  it('[SEN-06] [CL-SEN-06] lists the types of the other cases in ascending order, each once', async () => {
    const { id, gameId } = validCase(0);
    await addCase(TRADE, gameId);
    await addCase(ARENA, gameId);

    await expect(read([id])).resolves.toStrictEqual([[id, [ARENA, TRADE]]]);
  });

  it('[CL-SEN-29] lists a validated type beside a case of a withdrawn, proposed or rejected type, which lists the validated one while the validated one lists nothing', async () => {
    const { id, gameId } = validCase(1);
    const withdrawn = await addCase(WITHDRAWN, gameId);
    const proposed = await addCase(PROPOSED, gameId);
    const rejected = await addCase(REJECTED, gameId);

    await expect(read([id, withdrawn, proposed, rejected])).resolves.toStrictEqual([
      [id, []],
      [withdrawn, [MEDIA_STORM]],
      [proposed, [MEDIA_STORM]],
      [rejected, [MEDIA_STORM]],
    ]);
  });

  it('[CL-SEN-29] lists nothing for two cases of withdrawn types on one game', async () => {
    const stranger = await insertPlayer(db, { source: 'p02' });
    const { gameId } = validCase(1);
    const withdrawn = await addCase(WITHDRAWN, gameId, stranger.id);
    const other = await addCase(OTHER_WITHDRAWN, gameId, stranger.id);

    await expect(read([withdrawn, other])).resolves.toStrictEqual([
      [withdrawn, []],
      [other, []],
    ]);
  });

  it('[SEN-06] [CL-SEN-06] counts the other cases of the player in any state, an excluded case and a case not measurable included', async () => {
    const { excluded } = world;
    const gameId = excluded.measuredGameId ?? NO_CASE;
    const [notMeasurable] = await db
      .insert(cases)
      .values({
        playerId: excluded.playerId,
        eventTypeId: ARENA,
        origin: 'historical',
        status: 'not_measurable',
        statusReason: 'box_score_unavailable',
        referenceInstantOrigin: 'known_in_advance',
        measuredGameId: gameId,
      })
      .returning({ id: cases.id });

    expect(excluded.status).toBe('excluded');
    await expect(read([excluded.id, notMeasurable?.id ?? NO_CASE])).resolves.toStrictEqual([
      [excluded.id, [ARENA]],
      [notMeasurable?.id, [MEDIA_STORM]],
    ]);
  });

  it('[SEN-06] [CL-SEN-06] lists nothing for a case without a measured game, even beside other cases without one', async () => {
    const { notMeasurable } = world;
    const beside = await addCase(ARENA, null);

    expect(notMeasurable.measuredGameId).toBeNull();
    await expect(read([notMeasurable.id, beside])).resolves.toStrictEqual([
      [notMeasurable.id, []],
      [beside, []],
    ]);
  });

  it('[SEN-06] [CL-SEN-06] lists nothing for an identifier that names no case', async () => {
    await expect(read([NO_CASE])).resolves.toStrictEqual([[NO_CASE, []]]);
  });

  it('[SEN-06] [CL-SEN-06] counts no case of another followed player on the same game', async () => {
    const stranger = await insertPlayer(db, { source: 'p02' });
    const { id, gameId } = validCase(2);
    const theirs = await addCase(ARENA, gameId, stranger.id);

    await expect(read([id, theirs])).resolves.toStrictEqual([
      [id, []],
      [theirs, []],
    ]);
  });

  it('[SEN-06] [CL-SEN-06] counts no case of the player on another game', async () => {
    const { id } = validCase(3);
    await addCase(ARENA, validCase(4).gameId);

    await expect(read([id])).resolves.toStrictEqual([[id, []]]);
  });

  it('[CL-SUI-06] [SEN-06] gives each of several cases of several games its own list, in the order the cases are given and the types in ascending order', async () => {
    const [one, two, three] = [validCase(0), validCase(1), validCase(2)];
    const twoOnTwo = [await addCase(TRADE, two.gameId), await addCase(ARENA, two.gameId)];
    const arenaOnOne = await addCase(ARENA, one.gameId);

    await expect(read([three.id, arenaOnOne, ...twoOnTwo, two.id, one.id])).resolves.toStrictEqual([
      [three.id, []],
      [arenaOnOne, [MEDIA_STORM]],
      [twoOnTwo[0], [ARENA, MEDIA_STORM]],
      [twoOnTwo[1], [MEDIA_STORM, TRADE]],
      [two.id, [ARENA, TRADE]],
      [one.id, [ARENA]],
    ]);
  });

  it('[CL-SUI-06] sends one statement for three cases on games, limited to the distinct cases given and to the validated types, and none for an empty list', async () => {
    const [one, two, three] = [validCase(0), validCase(1), validCase(2)];
    await addCase(ARENA, one.gameId);
    const ids = [one.id, two.id, three.id];
    const statements: string[] = [];
    const none: string[] = [];

    const gave = await db.transaction(async (tx) => {
      recordStatements(tx, statements);
      return coOccurringTypeIds(tx, [...ids, one.id]);
    });
    const gaveNone = await db.transaction(async (tx) => {
      recordStatements(tx, none);
      return coOccurringTypeIds(tx, []);
    });

    expect([...gave]).toStrictEqual([
      [one.id, [ARENA]],
      [two.id, []],
      [three.id, []],
    ]);
    expect(statements).toHaveLength(1);
    expect(statements[0]?.endsWith(` ${JSON.stringify([...ids, 'validated'])}`)).toBe(true);
    expect(gaveNone.size).toBe(0);
    expect(none).toStrictEqual([]);
  });
});
