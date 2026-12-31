import { and, asc, eq, gt, or } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestDatabase, eventTypes, games, teamSourceRefs, typeSheetVersions } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  leaguePlayerId,
  MEDIA_STORM,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { requestItems } from './requests';

import type { RequestTodoItem } from './requests';
import type { AttachedEvent } from '@/lib/backtests';
import type { Database, Transaction } from '@/lib/db';
import type { LeaguePlayer } from '@/lib/testing';
import type { EpochMs } from '@/lib/time';

// Sunday 8 November 2026, noon in New York.
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LAST_SECOND = 1;
const DEFAULT_SOON_HOURS = 24;
const FEUD = 'player-feud';
// An identifier that no request holds.
const NO_REQUEST = 0;

const ago = (ms: number) => new Date(NOW - ms);

/** The team of the league that the source names `ref`. */
async function teamIdOf(db: Database, ref: string): Promise<number> {
  const [team] = await db
    .select({ id: teamSourceRefs.teamId })
    .from(teamSourceRefs)
    .where(eq(teamSourceRefs.sourceTeamRef, ref));
  if (team === undefined) {
    throw new Error(`The team ${ref} is missing from the league`);
  }
  return team.id;
}

/** The first game of the league's team `ref` that is scheduled after now. */
async function nextGameOf(db: Database, ref: string) {
  const teamId = await teamIdOf(db, ref);
  const ofTeam = or(eq(games.homeTeamId, teamId), eq(games.awayTeamId, teamId));
  const later = gt(games.scheduledStartAt, new Date(NOW));
  const [game] = await db
    .select()
    .from(games)
    .where(and(ofTeam, eq(games.status, 'scheduled'), later))
    .orderBy(asc(games.scheduledStartAt))
    .limit(1);
  if (game === undefined) {
    throw new Error(`The team ${ref} has no game left`);
  }
  return game;
}

/** The media storm `id` attached to a request, its game not known. */
const attachedEvent = (id: number): AttachedEvent => ({
  id,
  description: 'Every outlet covered the player on the same day.',
  eventType: { id: MEDIA_STORM, name: 'Media storm' },
  referenceAt: NOW,
  expectedGame: { kind: 'no_game_scheduled', reason: 'offseason' },
  timing: null,
  isDismissed: false,
});

/** A Lot 2 reaction that gives each request of `entries` its events. */
const reactionGiving = (entries: readonly (readonly [number, readonly AttachedEvent[]])[]) =>
  vi
    .fn<
      (
        reader: Database | Transaction,
        requestIds: readonly number[],
        at: EpochMs,
      ) => Promise<ReadonlyMap<number, readonly AttachedEvent[]>>
    >()
    .mockResolvedValue(new Map(entries));

/** The number of statements that one read of the section sends. */
async function statementsOfRead(db: Database): Promise<number> {
  const statements: string[] = [];
  const logQuery = (query: string) => {
    statements.push(query);
  };
  Object.assign(db._.session, { logger: { logQuery } });
  await requestItems(db, 1);
  return statements.length;
}

describe('the requests to do of the to-do list', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    await insertEventType(db);
    await insertLeagueSeason(db, '2025-26');
    await insertLeagueSeason(db, '2026-27');
    const restoreClock = installFakeClock(fixedClock(NOW));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Follows the invented player `source` on the league's team `team`, or on none. */
  async function follow(source: LeaguePlayer, team?: string) {
    const currentTeamId = team === undefined ? undefined : await teamIdOf(db, team);
    return insertPlayer(db, { source, overrides: { currentTeamId } });
  }

  async function followId(source: LeaguePlayer, team?: string) {
    const player = await follow(source, team);
    return player.id;
  }

  /** Reads the section with the clock at `at`, then puts the clock back. */
  async function itemsAt(at: number): Promise<readonly RequestTodoItem[]> {
    const restore = installFakeClock(fixedClock(toEpochMs(at)));
    try {
      return await requestItems(db, 1);
    } finally {
      restore();
    }
  }

  /** The deadline soon mark of the one item, read with the clock `msBeforeStart` before his game. */
  async function isSoonWhen(msBeforeStart: number, startAt: number): Promise<boolean | undefined> {
    const [item] = await itemsAt(startAt - msBeforeStart);
    return item?.isDeadlineSoon;
  }

  it('[IHM-20] [BKT-17] holds one item per request to do, oldest first, with its player, trigger, kind, deadline and the screen of the request, and never an imported or canceled one', async () => {
    const [gameOfTeam1, gameOfTeam2] = [await nextGameOf(db, '1'), await nextGameOf(db, '2')];
    const newer = await insertRequest(db, {
      playerId: await followId('p01', '1'),
      overrides: { createdAt: ago(2 * DAY) },
    });
    const older = await insertRequest(db, {
      playerId: await followId('p02', '2'),
      overrides: {
        createdAt: ago(5 * DAY),
        kind: 'supplement',
        trigger: 'type_validated',
        triggerEventTypeId: MEDIA_STORM,
      },
    });
    const noTeamPlayer = await follow('p03');
    const withoutTeam = await insertRequest(db, {
      playerId: noTeamPlayer.id,
      overrides: { createdAt: ago(3 * DAY), kind: 'full_redo' },
    });
    const imported = await insertRequest(db, {
      playerId: await followId('p04', '1'),
      overrides: { createdAt: ago(9 * DAY) },
    });
    await insertImport(db, { request: imported });
    await insertRequest(db, {
      playerId: leaguePlayerId('p04'),
      overrides: { createdAt: ago(8 * DAY), status: 'canceled', canceledAt: ago(HOUR) },
    });

    const items = await requestItems(db, 1);

    expect(items).toStrictEqual([
      {
        ref: { kind: 'request', id: older.id },
        id: older.id,
        reference: older.reference,
        player: { id: leaguePlayerId('p02'), displayName: 'Dario Castell' },
        trigger: 'type_validated',
        requestKind: 'supplement',
        deadline: {
          kind: 'game',
          scheduledStartAt: gameOfTeam2.scheduledStartAt.getTime(),
          isStartTimeTbd: false,
        },
        isDeadlineSoon: false,
        lastCopiedAt: null,
        outdatedTypes: [],
        attachedEvents: [],
      },
      {
        ref: { kind: 'request', id: withoutTeam.id },
        id: withoutTeam.id,
        reference: withoutTeam.reference,
        player: { id: noTeamPlayer.id, displayName: noTeamPlayer.displayName },
        trigger: 'manual_action',
        requestKind: 'full_redo',
        deadline: { kind: 'no_game_scheduled', reason: 'player_without_team' },
        isDeadlineSoon: false,
        lastCopiedAt: null,
        outdatedTypes: [],
        attachedEvents: [],
      },
      {
        ref: { kind: 'request', id: newer.id },
        id: newer.id,
        reference: newer.reference,
        player: { id: leaguePlayerId('p01'), displayName: 'Ansel Varga' },
        trigger: 'manual_action',
        requestKind: 'initial',
        deadline: {
          kind: 'game',
          scheduledStartAt: gameOfTeam1.scheduledStartAt.getTime(),
          isStartTimeTbd: false,
        },
        isDeadlineSoon: false,
        lastCopiedAt: null,
        outdatedTypes: [],
        attachedEvents: [],
      },
    ]);
    expect(items.map((item) => item.ref.id)).toStrictEqual([older.id, withoutTeam.id, newer.id]);
  });

  it('[BKT-17] [CL-IHM-16] lists requests created at one instant by ascending identifier, whatever their players, and after an older request', async () => {
    const sameInstant = { createdAt: ago(2 * DAY) };
    const first = await insertRequest(db, {
      playerId: await followId('p03'),
      overrides: sameInstant,
    });
    const second = await insertRequest(db, {
      playerId: await followId('p01'),
      overrides: sameInstant,
    });
    const third = await insertRequest(db, {
      playerId: await followId('p02'),
      overrides: sameInstant,
    });
    const older = await insertRequest(db, {
      playerId: await followId('p04'),
      overrides: { createdAt: ago(4 * DAY) },
    });

    const items = await requestItems(db, 1);

    expect(items.map((item) => item.id)).toStrictEqual([older.id, first.id, second.id, third.id]);
    expect(first.id).toBeLessThan(second.id);
    expect(second.id).toBeLessThan(third.id);
  });

  it('[IHM-20] reads the clock once for a read, so that the deadline soon mark compares with the instant that the requests were read at', async () => {
    const game = await nextGameOf(db, '1');
    const startAt = game.scheduledStartAt.getTime();
    await insertRequest(db, { playerId: await followId('p01', '1') });
    const firstRead = startAt - DEFAULT_SOON_HOURS * HOUR;
    let reads = 0;
    const restore = installFakeClock({
      now: () => {
        const at = toEpochMs(firstRead + reads * HOUR);
        reads += 1;
        return at;
      },
    });
    try {
      const [item] = await requestItems(db, 1);

      expect(item?.isDeadlineSoon).toBe(false);
      expect(reads).toBe(1);
    } finally {
      restore();
    }
  });

  it('[IHM-20] [BKT-16] carries the refusal of the schedule read as the deadline and never marks it soon', async () => {
    await db.delete(games).where(gt(games.id, 0));
    await insertRequest(db, { playerId: await followId('p01', '1') });

    const [item] = await requestItems(db, 1);

    expect(item?.deadline).toStrictEqual({
      kind: 'schedule_not_read',
      candidates: ['2025-26', '2026-27'],
    });
    expect(item?.isDeadlineSoon).toBe(false);
  });

  it('[IHM-20] marks a request deadline soon exactly when its game starts less than the delay of the parameter away', async () => {
    const game = await nextGameOf(db, '1');
    const startAt = game.scheduledStartAt.getTime();
    await insertRequest(db, { playerId: await followId('p01', '1') });
    const delay = DEFAULT_SOON_HOURS * HOUR;

    expect([
      await isSoonWhen(delay + LAST_SECOND, startAt),
      await isSoonWhen(delay, startAt),
      await isSoonWhen(delay - LAST_SECOND, startAt),
    ]).toStrictEqual([false, false, true]);
  });

  it('[IHM-20] reads the delay of display.deadlineSoonHours when the owner changed it', async () => {
    const game = await nextGameOf(db, '1');
    const startAt = game.scheduledStartAt.getTime();
    await insertRequest(db, { playerId: await followId('p01', '1') });
    const thirtyHours = 30 * HOUR;
    expect(await isSoonWhen(thirtyHours, startAt)).toBe(false);

    await setOwnerParam(db, 'display.deadlineSoonHours', 48);

    expect(await isSoonWhen(thirtyHours, startAt)).toBe(true);
    expect(await isSoonWhen(48 * HOUR, startAt)).toBe(false);
  });

  it('[IHM-20] [BKT-16] [CL-BKT-24] marks soon from the deemed start of a game whose time is to be determined, which the item says without its days', async () => {
    const game = await nextGameOf(db, '1');
    await db.update(games).set({ isStartTimeTbd: true }).where(eq(games.id, game.id));
    await insertRequest(db, { playerId: await followId('p01', '1') });
    const startAt = game.scheduledStartAt.getTime();

    const [soon] = await itemsAt(startAt - HOUR);
    const [far] = await itemsAt(startAt - 2 * DAY);

    expect(soon?.deadline).toStrictEqual({
      kind: 'game',
      scheduledStartAt: startAt,
      isStartTimeTbd: true,
    });
    expect([soon?.isDeadlineSoon, far?.isDeadlineSoon]).toStrictEqual([true, false]);
  });

  it('[IHM-20] never marks "no game scheduled" as soon, whatever the delay', async () => {
    await insertRequest(db, { playerId: await followId('p03') });
    await setOwnerParam(db, 'display.deadlineSoonHours', 168);

    const [item] = await requestItems(db, 1);

    expect(item?.deadline.kind).toBe('no_game_scheduled');
    expect(item?.isDeadlineSoon).toBe(false);
  });

  it('[IHM-20] [BKT-20] carries the instant at which the prompt was last copied, and null before any copy', async () => {
    await insertRequest(db, {
      playerId: await followId('p03'),
      overrides: { createdAt: ago(3 * DAY), lastCopiedAt: ago(HOUR) },
    });
    await insertRequest(db, {
      playerId: await followId('p02', '2'),
      overrides: { createdAt: ago(2 * DAY) },
    });

    const items = await requestItems(db, 1);

    expect(items.map((item) => item.lastCopiedAt)).toStrictEqual([NOW - HOUR, null]);
  });

  it('[IHM-20] [TAX-23] gives the types whose sheet changed since the prompt of the request, with both versions, and none for a current prompt', async () => {
    await insertEventType(db, { id: FEUD, name: 'Player feud' });
    const outdated = await insertRequest(db, {
      playerId: await followId('p01', '1'),
      types: [{ eventTypeId: MEDIA_STORM, startOn: '2023-10-24', endOn: '2026-11-08' }],
      overrides: { createdAt: ago(2 * DAY) },
    });
    const current = await insertRequest(db, {
      playerId: await followId('p02', '2'),
      types: [{ eventTypeId: FEUD, startOn: '2023-10-24', endOn: '2026-11-08' }],
      overrides: { createdAt: ago(DAY) },
    });
    await db.insert(typeSheetVersions).values({
      eventTypeId: MEDIA_STORM,
      versionNumber: 2,
      kind: 'substantive_change',
      substantiveScope: 'broadens',
      content: { name: MEDIA_STORM },
    });
    await db
      .update(eventTypes)
      .set({ currentVersionNumber: 2 })
      .where(eq(eventTypes.id, MEDIA_STORM));

    const items = await requestItems(db, 1);

    expect(items.map((item) => [item.id, item.outdatedTypes])).toStrictEqual([
      [
        outdated.id,
        [
          {
            eventTypeId: MEDIA_STORM,
            name: 'Media storm',
            usedVersionNumber: 1,
            currentVersionNumber: 2,
          },
        ],
      ],
      [current.id, []],
    ]);
  });

  it('[IHM-20] [BKT-07] fills the attached events of each request with what the Lot 2 reactions give it, and adds, removes and moves no request', async () => {
    const older = await insertRequest(db, {
      playerId: await followId('p03'),
      overrides: { createdAt: ago(2 * DAY) },
    });
    const newer = await insertRequest(db, {
      playerId: await followId('p01', '1'),
      overrides: { createdAt: ago(DAY) },
    });
    const [first, second] = await requestItems(db, 1);
    const [one, two, stray] = [attachedEvent(1), attachedEvent(2), attachedEvent(3)];

    const items = await requestItems(db, 2, [
      reactionGiving([
        [NO_REQUEST, [stray]],
        [newer.id, [two]],
      ]),
      reactionGiving([[newer.id, [one]]]),
    ]);

    expect(items).toStrictEqual([first, { ...second, attachedEvents: [two, one] }]);
    expect(items.map((item) => item.id)).toStrictEqual([older.id, newer.id]);
  });

  it('[IHM-20] [IHM-65] calls the Lot 2 reactions only while Lot 2 is active and a request waits, once, with the requests in their order and the instant of the read', async () => {
    const reaction = reactionGiving([]);
    await requestItems(db, 2, [reaction]);
    const newer = await insertRequest(db, {
      playerId: await followId('p03'),
      overrides: { createdAt: ago(DAY) },
    });
    const older = await insertRequest(db, {
      playerId: await followId('p04'),
      overrides: { createdAt: ago(2 * DAY) },
    });
    const inLot1 = await requestItems(db, 1, [reaction]);

    // Counted, since a failure of the other matchers would print the database.
    expect(reaction).toHaveBeenCalledTimes(0);

    const inLot2 = await requestItems(db, 2, [reaction]);

    const calls = reaction.mock.calls.map(([reader, ids, at]) => [reader === db, ids, at]);
    expect(calls).toStrictEqual([[true, [older.id, newer.id], NOW]]);
    expect(inLot2).toStrictEqual(inLot1);
  });

  it('[IHM-20] reads neither the parameter nor the prompts while no request waits, then sends statements in proportion to the requests', async () => {
    const counts: number[] = [];
    let nextIndex = 1;
    async function addRequests(upTo: number) {
      for (; nextIndex <= upTo; nextIndex += 1) {
        const player = await insertPlayer(db, {
          overrides: {
            id: `0f6c2a4e-8b1d-4c3f-9a7e-${String(nextIndex).padStart(12, '0')}`,
            displayName: `Invented player ${String(nextIndex)}`,
          },
        });
        await insertRequest(db, { playerId: player.id });
      }
    }

    counts.push(await statementsOfRead(db));
    for (const total of [1, 3, 30]) {
      await addRequests(total);
      counts.push(await statementsOfRead(db));
    }

    expect(counts).toStrictEqual([2, 13, 27, 216]);
  });
});
