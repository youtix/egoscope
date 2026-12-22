import { and, eq, or } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  backtestRequestEvents,
  createTestDatabase,
  events,
  eventTypes,
  games,
  outboxFacts,
  teamSourceRefs,
  typeSheetVersions,
} from '@/lib/db';
import { err } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertDetectedEvent,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { routeDetectedEvent } from './detection';
import {
  attachedEvents,
  attachedEventTypes,
  rankedTodoRequests,
  urgentDeadlines,
} from './detection-reads';
import { list, requestsToDo } from './queries';
import { get } from './request-detail';
import { outdatedPrompts } from './sheet-versions';

import type * as Backtests from '.';
import type { Database, Transaction } from '@/lib/db';
import type { LeaguePlayer, RequestRow } from '@/lib/testing';
import type { EpochMs } from '@/lib/time';

// Sunday 8 November 2026, noon in New York: 2026-27 is played up to the 7th, and each team
// plays next on the 10th, the 13th and the 16th, at 19:30 US Eastern; team 1 meets team 3 on
// the 10th, team 4 meets team 2 (the league's README and its round robin).
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// An hour before now: the first game of a team after it is that of the 10th.
const BEFORE_NOV_10 = toEpochMs(NOW - HOUR);
const NOV_10_START = toEpochMs(Date.UTC(2026, 10, 11, 0, 30));
const NOV_13_START = toEpochMs(Date.UTC(2026, 10, 14, 0, 30));
// Six hours after the start of the game of the 10th: the next game is that of the 13th.
const BETWEEN_NOV_10_AND_13 = toEpochMs(Date.UTC(2026, 10, 11, 6, 30));
// Noon UTC on 17 November, after the last stored game of 2026-27, that of the 16th.
const AFTER_LAST_GAME = toEpochMs(Date.UTC(2026, 10, 17, 12, 0));
// 00:00 US Eastern time on 10 November 2026, the deemed start of a game whose time is to be
// determined (CL-STA-14).
const DEEMED_START = toEpochMs(Date.UTC(2026, 10, 10, 5, 0));
// 10 January 2028, noon in New York: no stored span tells its season.
const UNREAD_SEASON_DAY = toEpochMs(Date.UTC(2028, 0, 10, 17, 0));
const DESCRIPTION = 'Every outlet covered the player on the same day.';
const PASS_ID = '0b9f3c1e-5a7d-4e62-8c14-7f2d9a6b3e05';
const P01 = leaguePlayerId('p01');
const P03 = leaguePlayerId('p03');
const P04 = leaguePlayerId('p04');
// The read of the attached events, then the three of the expected games: his lines, his
// team history and his teams' games.
const EVENTS_READ = 1;
const GAMES_READS = 3;
// The reads of a player's next game (STA-26), which also give the "no game scheduled" answer.
const NEXT_GAME_READS = 7;
// The to-do list: its rows and the owner's time zone, then the urgency, then the next game of
// each player whose request is not urgent.
const TODO_READS = 2;

/** Notes in `statements` the text of every statement that `db` sends from now on. */
function recordStatements(
  db: Pick<Database, '_'> | Pick<Transaction, '_'>,
  statements: string[],
): void {
  Object.assign(db._.session, {
    logger: {
      logQuery: (query: string) => {
        statements.push(query);
      },
    },
  });
}

/** An attached media storm as the request's screen shows it. */
const shown = (id: number, referenceAt: EpochMs, rest: object) => ({
  id,
  description: DESCRIPTION,
  eventType: { id: MEDIA_STORM, name: 'Media storm' },
  referenceAt,
  isDismissed: false,
  ...rest,
});
const gameAt = (gameId: number, scheduledStartAt: EpochMs, isStartTimeTbd = false) => ({
  kind: 'game',
  gameId,
  scheduledStartAt,
  isStartTimeTbd,
});

async function teamOf(db: Database, ref: string): Promise<number> {
  const [team] = await db
    .select({ id: teamSourceRefs.teamId })
    .from(teamSourceRefs)
    .where(eq(teamSourceRefs.sourceTeamRef, ref));
  return team?.id ?? 0;
}

/** The game that the league's team 1 plays on the US date `day`. */
async function gameOn(db: Database, day: string): Promise<number> {
  const teamId = await teamOf(db, '1');
  const ofTeam = or(eq(games.homeTeamId, teamId), eq(games.awayTeamId, teamId));
  const [game] = await db
    .select({ id: games.id })
    .from(games)
    .where(and(eq(games.gameDayOn, day), ofTeam));
  return game?.id ?? 0;
}

describe('the urgency of the requests to do', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let backtests: typeof Backtests;
  let db: Database;

  /** Follows the invented player `source`, on the league's team `team`, with his lines. */
  async function follow(source: LeaguePlayer, team: string) {
    const player = await insertPlayer(db, {
      source,
      overrides: { currentTeamId: await teamOf(db, team) },
    });
    await insertBoxScores(db, { playerId: player.id, source, season: '2026-27' });
  }

  // The module as a build of Lot 2 loads it; the reads imported above are those of Lot 1.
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
    await follow('p01', '1');
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Makes the time of the game of team 1 on 10 November to be determined. */
  async function leaveTimeToBeDetermined() {
    await db
      .update(games)
      .set({ isStartTimeTbd: true, scheduledStartAt: new Date(DEEMED_START) })
      .where(eq(games.id, await gameOn(db, '2026-11-10')));
  }

  /** A request to do of `playerId`, asked by hand `age` ago for the media storm. */
  async function requestOf(playerId: string, age = DAY): Promise<RequestRow> {
    return insertRequest(db, { playerId, overrides: { createdAt: new Date(NOW - age) } });
  }

  /** A detected media storm of the request's player, dated `referenceAt` and attached to it. */
  async function attach(request: RequestRow, referenceAt = BEFORE_NOV_10): Promise<number> {
    const overrides = { referenceAt: new Date(referenceAt) };
    const event = await insertDetectedEvent(db, { playerId: request.playerId, overrides });
    await db
      .insert(backtestRequestEvents)
      .values({ backtestRequestId: request.id, playerEventId: event.id });
    return event.id;
  }

  async function dismiss(eventId: number) {
    await db
      .update(events)
      .set({
        detectedStatus: 'dismissed',
        dismissalReason: 'not_an_event',
        dismissedAt: new Date(NOW),
      })
      .where(eq(events.id, eventId));
  }

  /** Three requests to do: of P04, the oldest, of P03 on team 4, then of P01 on team 1. */
  async function threeRequests() {
    await insertPlayer(db, { source: 'p04' });
    await follow('p03', '4');
    return {
      oldest: await requestOf(P04, 3 * DAY),
      older: await requestOf(P03, 2 * DAY),
      newest: await requestOf(P01, DAY),
    };
  }

  /** The identifier, rank and urgency of each request of the to-do list at now. */
  async function ranked() {
    const requests = await backtests.rankedTodoRequests(db, NOW);
    return requests.map(({ id, rank, isUrgent }) => ({ id, rank, isUrgent }));
  }

  describe('attachedEvents', () => {
    it('[BKT-18] [CL-BKT-23] shows an event whose expected game is upcoming with that game, which makes its request urgent, in four statements', async () => {
      const request = await requestOf(P01);
      const eventId = await attach(request);
      const game = gameAt(await gameOn(db, '2026-11-10'), NOV_10_START);
      const statements: string[] = [];
      recordStatements(db, statements);

      const attached = await backtests.attachedEvents(db, request.id, NOW);

      expect(statements).toHaveLength(EVENTS_READ + GAMES_READS);
      expect(attached).toStrictEqual({
        isUrgent: true,
        events: [shown(eventId, BEFORE_NOV_10, { expectedGame: game, timing: 'upcoming' })],
      });
    });

    it('[CL-BKT-24] [BKT-18] counts a game whose time is to be determined from its deemed start, and marks it "time TBD"', async () => {
      const request = await requestOf(P01);
      const eventId = await attach(request);
      await leaveTimeToBeDetermined();
      const game = gameAt(await gameOn(db, '2026-11-10'), DEEMED_START, true);

      const reads = [
        await backtests.attachedEvents(db, request.id, toEpochMs(DEEMED_START - 1)),
        await backtests.attachedEvents(db, request.id, DEEMED_START),
      ];

      expect(reads).toStrictEqual([
        {
          isUrgent: true,
          events: [shown(eventId, BEFORE_NOV_10, { expectedGame: game, timing: 'upcoming' })],
        },
        {
          isUrgent: false,
          events: [shown(eventId, BEFORE_NOV_10, { expectedGame: game, timing: 'played' })],
        },
      ]);
    });

    it('[BKT-18] [CA-BKT-11] [CL-BKT-23] shows "played" from the scheduled start of the expected game, and the request is no longer urgent', async () => {
      const request = await requestOf(P01);
      await attach(request);

      const reads = [
        await backtests.attachedEvents(db, request.id, toEpochMs(NOV_10_START - 1)),
        await backtests.attachedEvents(db, request.id, NOV_10_START),
      ];

      expect(reads.map((read) => [read.isUrgent, read.events[0]?.timing])).toStrictEqual([
        [true, 'upcoming'],
        [false, 'played'],
      ]);
    });

    it('[CL-BKT-23] [STA-26] [BKT-16] shows "no game scheduled" with its reason for an event without a known game, which gives no urgency', async () => {
      await insertPlayer(db, { source: 'p04' });
      const withoutTeam = await requestOf(P04);
      const withoutTeamEvent = await attach(withoutTeam);
      const request = await requestOf(P01);
      const lateEvent = await attach(request, AFTER_LAST_GAME);

      const reads = [
        await backtests.attachedEvents(db, withoutTeam.id, NOW),
        await backtests.attachedEvents(db, request.id, UNREAD_SEASON_DAY),
      ];

      expect(reads).toStrictEqual([
        {
          isUrgent: false,
          events: [
            shown(withoutTeamEvent, BEFORE_NOV_10, {
              expectedGame: { kind: 'no_game_scheduled', reason: 'player_without_team' },
              timing: null,
            }),
          ],
        },
        {
          isUrgent: false,
          events: [
            shown(lateEvent, AFTER_LAST_GAME, {
              expectedGame: { kind: 'schedule_not_read', candidates: ['2027-28', '2028-29'] },
              timing: null,
            }),
          ],
        },
      ]);
    });

    it('[BKT-14] [BKT-18] [CL-BKT-23] keeps a dismissed event without the urgency it gave, and lists a withdrawn one no more', async () => {
      const request = await requestOf(P01);
      const dismissed = await attach(request);
      const withdrawn = await attach(request);

      await dismiss(dismissed);
      const oneLeft = await backtests.attachedEvents(db, request.id, NOW);
      await db.delete(events).where(eq(events.id, withdrawn));
      const noneLeft = await backtests.attachedEvents(db, request.id, NOW);

      const game = gameAt(await gameOn(db, '2026-11-10'), NOV_10_START);
      const dismissedShown = shown(dismissed, BEFORE_NOV_10, {
        expectedGame: game,
        timing: 'upcoming',
        isDismissed: true,
      });
      expect(oneLeft).toStrictEqual({
        isUrgent: true,
        events: [
          dismissedShown,
          shown(withdrawn, BEFORE_NOV_10, { expectedGame: game, timing: 'upcoming' }),
        ],
      });
      expect(noneLeft).toStrictEqual({ isUrgent: false, events: [dismissedShown] });
    });

    it('[BKT-18] [CL-BKT-23] orders the events by the start of their expected game, those without one last, then by identifier, in the statements of one "no game scheduled" answer more', async () => {
      const request = await requestOf(P01);
      // Attached in another order than the one shown.
      const nov13 = await attach(request, BETWEEN_NOV_10_AND_13);
      const unknown = await attach(request, AFTER_LAST_GAME);
      const nov10 = await attach(request);
      const nov10Later = await attach(request);
      const statements: string[] = [];
      recordStatements(db, statements);

      const attached = await backtests.attachedEvents(db, request.id, NOW);

      expect(statements).toHaveLength(EVENTS_READ + GAMES_READS + NEXT_GAME_READS);
      expect(attached.events.map(({ id }) => id)).toStrictEqual([
        nov10,
        nov10Later,
        nov13,
        unknown,
      ]);
      expect(attached.events.map(({ expectedGame }) => expectedGame)).toStrictEqual([
        gameAt(await gameOn(db, '2026-11-10'), NOV_10_START),
        gameAt(await gameOn(db, '2026-11-10'), NOV_10_START),
        gameAt(await gameOn(db, '2026-11-13'), NOV_13_START),
        { kind: 'no_game_scheduled', reason: 'player_without_team' },
      ]);
    });

    it('[BKT-18] gives a request with no attached event, or one that is not to do, no urgency', async () => {
      const canceled = await insertRequest(db, {
        playerId: P01,
        overrides: { status: 'canceled', canceledAt: new Date(NOW - HOUR) },
      });
      await attach(canceled);
      const empty = await requestOf(P01);
      const statements: string[] = [];
      recordStatements(db, statements);

      const reads = [
        await backtests.attachedEvents(db, empty.id, NOW),
        await backtests.attachedEvents(db, canceled.id, NOW),
      ];

      expect(
        reads.map(({ isUrgent, events: shownEvents }) => [isUrgent, shownEvents.length]),
      ).toStrictEqual([
        [false, 0],
        [false, 1],
      ]);
      expect(statements).toHaveLength(EVENTS_READ + EVENTS_READ + GAMES_READS);
    });
  });

  describe('the to-do list of Lot 2', () => {
    it('[BKT-18] [H-BKT-04] [CL-BKT-23] [CL-BKT-24] [BKT-14] puts the urgent requests first, nearest deadline first and oldest first for one deadline, then the others oldest first', async () => {
      const { oldest, older, newest } = await threeRequests();
      await attach(older);
      const newestEvent = await attach(newest);

      const sameDeadline = await ranked();
      await leaveTimeToBeDetermined();
      const earlierDeadline = await ranked();
      await dismiss(newestEvent);
      const dismissed = await ranked();

      expect([sameDeadline, earlierDeadline, dismissed]).toStrictEqual([
        [
          { id: older.id, rank: 1, isUrgent: true },
          { id: newest.id, rank: 2, isUrgent: true },
          { id: oldest.id, rank: 3, isUrgent: false },
        ],
        [
          { id: newest.id, rank: 1, isUrgent: true },
          { id: older.id, rank: 2, isUrgent: true },
          { id: oldest.id, rank: 3, isUrgent: false },
        ],
        [
          { id: older.id, rank: 1, isUrgent: true },
          { id: oldest.id, rank: 2, isUrgent: false },
          { id: newest.id, rank: 3, isUrgent: false },
        ],
      ]);
    });

    it('[BKT-16] [BKT-17] [BKT-18] [CL-BKT-23] gives the urgent deadline, and not the next game, to every read of a request to do: the to-do list, the list, the request and the outdated prompts', async () => {
      const { oldest, older, newest } = await threeRequests();
      // An event dated 11 November, after now: its expected game, that of the 13th at home
      // against team 4, is the urgent deadline, while his next game is that of the 10th.
      await attach(newest, BETWEEN_NOV_10_AND_13);
      await db.insert(typeSheetVersions).values({
        eventTypeId: MEDIA_STORM,
        versionNumber: 2,
        kind: 'substantive_change',
        substantiveScope: 'broadens',
        content: { name: MEDIA_STORM, definition: 'A broader definition.' },
      });
      await db
        .update(eventTypes)
        .set({ currentVersionNumber: 2 })
        .where(eq(eventTypes.id, MEDIA_STORM));
      const urgent = {
        deadline: { kind: 'game', scheduledStartAt: NOV_13_START, isStartTimeTbd: false },
        nextGame: {
          gameId: await gameOn(db, '2026-11-13'),
          opponentTeamId: await teamOf(db, '4'),
          venue: 'home',
        },
      };

      const toDo = await backtests.requestsToDo(db, NOW);
      const page = await backtests.list(db, NOW, { status: 'to_do' });
      const detail = await backtests.get(db, newest.id, NOW);
      const outdated = await backtests.outdatedPrompts(db, NOW);

      expect({
        toDo: toDo.map(({ id, rank }) => [id, rank]),
        page: page.requests.map(({ id, rank }) => [id, rank]),
        outdated: outdated.map(({ id }) => id),
      }).toStrictEqual({
        toDo: [
          [newest.id, 1],
          [oldest.id, 2],
          [older.id, 3],
        ],
        page: [
          [newest.id, 1],
          [older.id, 3],
          [oldest.id, 2],
        ],
        outdated: [newest.id, oldest.id, older.id],
      });
      expect([toDo[0], page.requests[0], detail]).toMatchObject([
        urgent,
        urgent,
        { rank: 1, ...urgent },
      ]);
    });

    it('[BKT-17] [BKT-18] reads the to-do list in a known number of statements, for one request and for several', async () => {
      const statements: string[] = [];
      const urgentOne = await requestOf(P01);
      await attach(urgentOne);
      await attach(urgentOne);
      recordStatements(db, statements);
      await backtests.rankedTodoRequests(db, NOW);
      const forOne = statements.length;
      await follow('p03', '4');
      await attach(await requestOf(P03, 2 * DAY));
      await insertPlayer(db, { source: 'p04' });
      await requestOf(P04, 3 * DAY);
      statements.length = 0;

      await backtests.rankedTodoRequests(db, NOW);

      expect([forOne, statements.length]).toStrictEqual([
        EVENTS_READ + GAMES_READS + TODO_READS,
        EVENTS_READ + 2 * GAMES_READS + TODO_READS + NEXT_GAME_READS,
      ]);
    });
  });

  describe('the reads of Lot 1', () => {
    it('[CL-IHM-16] [BKT-17] [CL-BKT-08] reads no attached event: the requests to do stay oldest first, with the deadline of the next game', async () => {
      await insertPlayer(db, { source: 'p04' });
      const older = await requestOf(P04, 2 * DAY);
      const newer = await requestOf(P01);
      await attach(newer);
      await leaveTimeToBeDetermined();
      const statements: string[] = [];
      recordStatements(db, statements);

      const toDo = await requestsToDo(db, NOW);
      const page = await list(db, NOW, { status: 'to_do' });
      const detail = await get(db, newer.id, NOW);
      const outdated = await outdatedPrompts(db, NOW);
      const urgent = await urgentDeadlines(db, NOW);
      const types = await attachedEventTypes(db, newer.id);

      expect(detail).toMatchObject({
        rank: 2,
        deadline: { kind: 'game', scheduledStartAt: DEEMED_START },
      });
      expect({
        toDo: toDo.map(({ id, rank }) => [id, rank]),
        page: page.requests.map(({ id, rank }) => [id, rank]),
        outdated,
        urgent: urgent.size,
        types: types.size,
        eventReads: statements.filter((statement) => statement.includes('backtest_request_events')),
      }).toStrictEqual({
        toDo: [
          [older.id, 1],
          [newer.id, 2],
        ],
        page: [
          [newer.id, 2],
          [older.id, 1],
        ],
        outdated: [],
        urgent: 0,
        types: 0,
        eventReads: [],
      });
    });

    it('[BKT-03] [BKT-18] [CL-IHM-16] routes no detected event and shows no attached event, with no statement: the to-do list is that of Lot 1, none urgent', async () => {
      await insertPlayer(db, { source: 'p04' });
      const detected = await insertDetectedEvent(db, { playerId: P04 });
      const request = await requestOf(P01);
      await attach(request);
      const statements: string[] = [];
      recordStatements(db, statements);

      const routed = await db.transaction(async (tx) => {
        recordStatements(tx, statements);
        return routeDetectedEvent(tx, { eventId: detected.id, passId: PASS_ID });
      });
      const shownEvents = await attachedEvents(db, request.id, NOW);
      const lotTwoStatements = [...statements];
      const toDo = await rankedTodoRequests(db, NOW);

      expect({ routed, shownEvents, lotTwoStatements }).toStrictEqual({
        routed: err('lot_inactive'),
        shownEvents: { isUrgent: false, events: [] },
        lotTwoStatements: [],
      });
      const lotOneToDo = await requestsToDo(db, NOW);
      expect(toDo).toStrictEqual(lotOneToDo.map((summary) => ({ ...summary, isUrgent: false })));
      expect({
        toDo: toDo.map(({ id }) => id),
        facts: await db.select().from(outboxFacts),
        eventReads: statements.filter((statement) => statement.includes('backtest_request_events')),
      }).toStrictEqual({ toDo: [request.id], facts: [], eventReads: [] });
    });
  });
});
