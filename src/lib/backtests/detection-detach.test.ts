import { and, asc, eq, or, sql } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
  backtestRequestEvents,
  backtestRequests,
  createTestDatabase,
  events,
  games,
  outboxFacts,
  teamSourceRefs,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertDetectedEvent,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type * as Backtests from '.';
import type { Database } from '@/lib/db';
import type { LeaguePlayer, RequestFactoryOptions } from '@/lib/testing';
import type { EpochMs } from '@/lib/time';

// Sunday 8 November 2026, noon in New York: 2026-27 is played up to the 7th, and each team
// plays next on the 10th, then the 13th, at 19:30 US Eastern (the league's round robin).
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
// An hour before now: the first game of a team after it is that of the 10th.
const BEFORE_NOV_10 = toEpochMs(NOW - 3_600_000);
// Six hours after the start of the game of the 10th: the next game is that of the 13th.
const BETWEEN_NOV_10_AND_13 = toEpochMs(Date.UTC(2026, 10, 11, 6, 30));
const NOV_13_START = toEpochMs(Date.UTC(2026, 10, 14, 0, 30));
const ATTACHED_AT = new Date(Date.UTC(2026, 10, 8, 16, 0));
const IMPORTED_AT = new Date(Date.UTC(2026, 10, 3, 12, 0));
const CANCELED_AT = new Date(Date.UTC(2026, 10, 4, 12, 0));
const UNKNOWN_EVENT_ID = 9999;

const tableName = z.object({ name: z.string() });
const tableNames = z.object({ rows: z.array(tableName) });
const writtenRow = z.object({ row: z.string() });
const writtenRows = z.object({ rows: z.array(writtenRow) });

/** Every row of every table, with the transaction that last wrote it, so that any write shows. */
async function everyRow(db: Database): Promise<readonly string[]> {
  const listed = tableNames.parse(
    await db.execute(
      sql`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
    ),
  );
  const read = await db.execute(
    sql.join(
      listed.rows.map(
        ({ name }) =>
          sql`select concat(${name}::text, ' ', t.xmin::text, ' ', row_to_json(t)::text) as row from ${sql.identifier(name)} t`,
      ),
      sql` union all `,
    ),
  );
  return writtenRows
    .parse(read)
    .rows.map(({ row }) => row)
    .toSorted((a, b) => a.localeCompare(b, 'en'));
}

/** A link as `attach` writes it. */
const link = (requestId: number, eventId: number) => ({
  backtestRequestId: requestId,
  playerEventId: eventId,
  attachedAt: ATTACHED_AT,
});

describe('detachFromRequests', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let backtests: typeof Backtests;
  let db: Database;
  // Player A, the former player of the corrected event, and player B, who receives it.
  let playerA: string;
  let playerB: string;

  async function teamOf(ref: string): Promise<number> {
    const [team] = await db
      .select({ id: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, ref));
    return team?.id ?? 0;
  }

  /** Follows the invented player `source`, on the league's team `team`, with their lines. */
  async function follow(source: LeaguePlayer, team: string): Promise<string> {
    const player = await insertPlayer(db, {
      source,
      overrides: { currentTeamId: await teamOf(team) },
    });
    await insertBoxScores(db, { playerId: player.id, source, season: '2026-27' });
    return player.id;
  }

  // The module as a build of Lot 2 loads it, in which `attachedEvents` reads the links.
  beforeAll(async () => {
    vi.resetModules();
    vi.stubEnv('EGOSCOPE_LOT', '2');
    vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
    vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_backtests');
    backtests = await import('.');
  });

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(NOW));
    await insertLeagueSeason(db, '2026-27');
    await insertEventType(db);
    playerA = await follow('p01', '1');
    playerB = await follow('p03', '4');
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A request of `playerId` born of a detection, to do unless `overrides` says otherwise. */
  async function requestOf(playerId: string, overrides: RequestFactoryOptions['overrides'] = {}) {
    return insertRequest(db, { playerId, overrides: { trigger: 'detection', ...overrides } });
  }

  async function eventOf(playerId: string, referenceAt: EpochMs = BEFORE_NOV_10): Promise<number> {
    const overrides = { referenceAt: new Date(referenceAt) };
    const event = await insertDetectedEvent(db, { playerId, overrides });
    return event.id;
  }

  async function attach(requestId: number, eventId: number): Promise<void> {
    await db
      .insert(backtestRequestEvents)
      .values({ backtestRequestId: requestId, playerEventId: eventId, attachedAt: ATTACHED_AT });
  }

  /** Every link, by request then by event. */
  async function links() {
    return db
      .select()
      .from(backtestRequestEvents)
      .orderBy(
        asc(backtestRequestEvents.backtestRequestId),
        asc(backtestRequestEvents.playerEventId),
      );
  }

  async function detach(eventId: number, playerId: string): Promise<void> {
    await db.transaction(async (tx) => backtests.detachFromRequests(tx, { eventId, playerId }));
  }

  /** The identifier of the game that team 1, that of player A, plays on 13 November. */
  async function gameOfNovember13(): Promise<number> {
    const teamId = await teamOf('1');
    const ofTeam = or(eq(games.homeTeamId, teamId), eq(games.awayTeamId, teamId));
    const [game] = await db
      .select({ id: games.id })
      .from(games)
      .where(and(eq(games.gameDayOn, '2026-11-13'), ofTeam));
    return game?.id ?? 0;
  }

  it('[DET-42] leaves the former request with its other event alone, shown with its own expected game', async () => {
    const request = await requestOf(playerA);
    const corrected = await eventOf(playerA);
    const kept = await eventOf(playerA, BETWEEN_NOV_10_AND_13);
    await attach(request.id, corrected);
    await attach(request.id, kept);
    await db.update(events).set({ playerId: playerB }).where(eq(events.id, corrected));
    const before = await backtests.attachedEvents(db, request.id, NOW);

    await detach(corrected, playerA);

    // Before the call, the request of A lists the event that is now B's.
    expect(before.events.map(({ id }) => id)).toStrictEqual([corrected, kept]);
    await expect(links()).resolves.toStrictEqual([link(request.id, kept)]);
    await expect(backtests.attachedEvents(db, request.id, NOW)).resolves.toStrictEqual({
      isUrgent: true,
      events: [
        {
          id: kept,
          description: 'Every outlet covered the player on the same day.',
          eventType: { id: MEDIA_STORM, name: 'Media storm' },
          referenceAt: BETWEEN_NOV_10_AND_13,
          expectedGame: {
            kind: 'game',
            gameId: await gameOfNovember13(),
            scheduledStartAt: NOV_13_START,
            isStartTimeTbd: false,
          },
          timing: 'upcoming',
          isDismissed: false,
        },
      ],
    });
  });

  it('[DET-42] keeps a request whose only event leaves it to do, its row unchanged', async () => {
    const request = await requestOf(playerA);
    const corrected = await eventOf(playerA);
    await attach(request.id, corrected);

    await detach(corrected, playerA);

    await expect(links()).resolves.toStrictEqual([]);
    await expect(db.select().from(backtestRequests)).resolves.toStrictEqual([request]);
    expect(request.status).toBe('to_do');
  });

  it('[DET-42] takes the event out of a request to do, an imported one and a canceled one', async () => {
    const corrected = await eventOf(playerA);
    const requests = [
      await requestOf(playerA),
      await requestOf(playerA, { status: 'imported', importedAt: IMPORTED_AT }),
      await requestOf(playerA, { status: 'canceled', canceledAt: CANCELED_AT }),
    ];
    for (const { id } of requests) {
      await attach(id, corrected);
    }

    await detach(corrected, playerA);

    await expect(links()).resolves.toStrictEqual([]);
  });

  it("[DET-42] leaves the event's link to another player's request and the links of other events", async () => {
    const requestOfA = await requestOf(playerA);
    const requestOfB = await requestOf(playerB);
    const corrected = await eventOf(playerA);
    const other = await eventOf(playerA, BETWEEN_NOV_10_AND_13);
    await attach(requestOfA.id, corrected);
    await attach(requestOfA.id, other);
    await attach(requestOfB.id, corrected);

    await detach(corrected, playerA);

    await expect(links()).resolves.toStrictEqual([
      link(requestOfA.id, other),
      link(requestOfB.id, corrected),
    ]);
  });

  it('[DET-42] changes no row for an event with no link, or for an unknown event', async () => {
    const request = await requestOf(playerA);
    await attach(request.id, await eventOf(playerA));
    const unattached = await eventOf(playerA);
    const rows = await everyRow(db);

    await detach(unattached, playerA);
    await detach(UNKNOWN_EVENT_ID, playerA);

    await expect(everyRow(db)).resolves.toStrictEqual(rows);
  });

  it("[DET-42] [CL-ALE-09] works in the caller's transaction, whose rollback brings the link back, and writes no fact", async () => {
    const request = await requestOf(playerA);
    const corrected = await eventOf(playerA);
    await attach(request.id, corrected);

    const rolledBack = db.transaction(async (tx) => {
      await backtests.detachFromRequests(tx, { eventId: corrected, playerId: playerA });
      await expect(tx.$count(backtestRequestEvents)).resolves.toBe(0);
      await expect(tx.$count(outboxFacts)).resolves.toBe(0);
      tx.rollback();
    });

    await expect(rolledBack).rejects.toThrow('Rollback');
    await expect(links()).resolves.toStrictEqual([link(request.id, corrected)]);
  });
});
