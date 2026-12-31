import { and, eq, or } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  backtestRequestEvents,
  createTestDatabase,
  events,
  games,
  playerTeamChanges,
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
  insertUnmappedPlayer,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, gameDay, installFakeClock, toEpochMs } from '@/lib/time';

import { todoList } from './todo-list';

import type * as Todo from '.';
import type { RequestTodoItem } from './requests';
import type { AttachedEvent } from '@/lib/backtests';
import type { Database } from '@/lib/db';
import type { LeaguePlayer, RequestRow } from '@/lib/testing';

// Sunday 8 November 2026, noon in New York. In the league, team 1 meets team 3 and team 4
// meets team 2 on the 10th; each team then plays on the 13th and the 16th, its last game.
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const IN_6_HOURS = NOW + 6 * HOUR;
const IN_30_HOURS = NOW + 30 * HOUR;
const NOV_13_START = Date.UTC(2026, 10, 14, 0, 30);
// Between the games of the 10th and the 13th, then after the last stored game.
const BEFORE_NOV_13 = Date.UTC(2026, 10, 11, 6, 30);
const AFTER_LAST_GAME = Date.UTC(2026, 10, 17, 12, 0);
const ATTACHED_EVENTS_TABLE = 'backtest_request_events';

/** What a test reads of an attached event: its identifier, its timing and its game. */
const seen = ({ id, timing, expectedGame }: AttachedEvent) => [
  id,
  timing,
  expectedGame.kind === 'game' ? expectedGame.scheduledStartAt : expectedGame,
];

/** The games of the team `teamId`. */
const ofTeam = (teamId: number) => or(eq(games.homeTeamId, teamId), eq(games.awayTeamId, teamId));

/** The requests to do of the list. */
const requestsIn = (list: Todo.TodoList): readonly RequestTodoItem[] =>
  list.sections
    .flatMap((section) => section.items)
    .filter((item): item is RequestTodoItem => 'requestKind' in item);

describe('the attached events of the requests to do', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let lot2: typeof Todo;
  let db: Database;

  // The module as a build of Lot 2 loads it; the `todoList` imported above is that of Lot 1.
  beforeAll(async () => {
    vi.resetModules();
    vi.stubEnv('EGOSCOPE_LOT', '2');
    vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
    vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_todo');
    lot2 = await import('.');
  });

  async function teamOf(ref: string): Promise<number> {
    const [team] = await db
      .select({ id: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, ref));
    return team?.id ?? 0;
  }

  /** The game of 10 November of the league's team `ref`, which starts at `startAt` instead. */
  async function moveGameOfNov10(ref: string, startAt: number) {
    const teamId = await teamOf(ref);
    await db
      .update(games)
      .set({ scheduledStartAt: new Date(startAt), gameDayOn: gameDay(toEpochMs(startAt)) })
      .where(and(eq(games.gameDayOn, '2026-11-10'), ofTeam(teamId)));
  }

  /** A request to do of `source`, on the league's team `team`, created `age` before now. */
  async function requestOf(
    { source, team, age }: Readonly<{ source: LeaguePlayer; team: string; age: number }>,
    trigger: RequestRow['trigger'] = 'detection',
  ): Promise<RequestRow> {
    const player = await insertPlayer(db, {
      source,
      overrides: { currentTeamId: await teamOf(team) },
    });
    // His lines of the season tell the team that he plays for.
    await insertBoxScores(db, { playerId: player.id, source, season: '2026-27' });
    return insertRequest(db, {
      playerId: player.id,
      overrides: { trigger, createdAt: new Date(NOW - age) },
    });
  }

  /** A media storm of the request's player, dated `referenceAt`, attached to the request. */
  async function attach(request: RequestRow, referenceAt = NOW - HOUR): Promise<number> {
    const event = await insertDetectedEvent(db, {
      playerId: request.playerId,
      overrides: { referenceAt: new Date(referenceAt) },
    });
    await db
      .insert(backtestRequestEvents)
      .values({ backtestRequestId: request.id, playerEventId: event.id });
    return event.id;
  }

  /** The three requests of CA-IHM-04: a manual one, the oldest, and two born of a detection. */
  async function threeRequests() {
    const manual = await requestOf({ source: 'p02', team: '3', age: 3 * DAY }, 'manual_action');
    const in30Hours = await requestOf({ source: 'p01', team: '1', age: 2 * DAY });
    const in6Hours = await requestOf({ source: 'p03', team: '4', age: DAY });
    return { manual, in30Hours, in6Hours };
  }

  /** The requests to do of the Lot 2 list, read with the clock at `at`. */
  async function requestsAt(at: number = NOW): Promise<readonly RequestTodoItem[]> {
    const restore = installFakeClock(fixedClock(toEpochMs(at)));
    try {
      const list = await lot2.todoList(db);
      return requestsIn(list);
    } finally {
      restore();
    }
  }

  /** Each request to do at `at`, in order, with the timing of its first attached event. */
  async function timingsAt(at: number) {
    const items = await requestsAt(at);
    return items.map(({ id, attachedEvents }) => [id, attachedEvents[0]?.timing]);
  }

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(NOW));
    await insertLeagueSeason(db, '2026-27');
    await insertEventType(db);
    await moveGameOfNov10('1', IN_30_HOURS);
    await moveGameOfNov10('4', IN_6_HOURS);
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[CA-IHM-04] [IHM-20] [BKT-18] lists the request whose game starts in 6 h, then the one in 30 h, then the older manual one, only the first with its deadline soon', async () => {
    const { manual, in30Hours, in6Hours } = await threeRequests();
    const eventIn30Hours = await attach(in30Hours);
    const eventIn6Hours = await attach(in6Hours);

    const items = await requestsAt();

    expect(
      items.map(({ id, trigger, deadline, isDeadlineSoon, attachedEvents }) => ({
        id,
        trigger,
        deadline,
        isDeadlineSoon,
        events: attachedEvents.map((event) => seen(event)),
      })),
    ).toStrictEqual([
      {
        id: in6Hours.id,
        trigger: 'detection',
        deadline: { kind: 'game', scheduledStartAt: IN_6_HOURS, isStartTimeTbd: false },
        isDeadlineSoon: true,
        events: [[eventIn6Hours, 'upcoming', IN_6_HOURS]],
      },
      {
        id: in30Hours.id,
        trigger: 'detection',
        deadline: { kind: 'game', scheduledStartAt: IN_30_HOURS, isStartTimeTbd: false },
        isDeadlineSoon: false,
        events: [[eventIn30Hours, 'upcoming', IN_30_HOURS]],
      },
      {
        id: manual.id,
        trigger: 'manual_action',
        deadline: { kind: 'game', scheduledStartAt: IN_30_HOURS, isStartTimeTbd: false },
        isDeadlineSoon: false,
        events: [],
      },
    ]);
  });

  it('[BKT-07] [IHM-20] [BKT-18] [CL-BKT-23] gives a request asked by hand its attached events too, by the start of their games, the one without a known game last, a dismissed one marked', async () => {
    const request = await requestOf({ source: 'p01', team: '1', age: DAY }, 'manual_action');
    // Attached in another order than the one shown.
    const unknown = await attach(request, AFTER_LAST_GAME);
    const nov13 = await attach(request, BEFORE_NOV_13);
    const next = await attach(request);
    await db
      .update(events)
      .set({
        detectedStatus: 'dismissed',
        dismissalReason: 'not_an_event',
        dismissedAt: new Date(NOW),
      })
      .where(eq(events.id, next));

    const [item, ...others] = await requestsAt();

    expect(others).toStrictEqual([]);
    expect(item?.attachedEvents.map((event) => seen(event))).toStrictEqual([
      [next, 'upcoming', IN_30_HOURS],
      [nov13, 'upcoming', NOV_13_START],
      [unknown, null, { kind: 'no_game_scheduled', reason: 'player_without_team' }],
    ]);
    expect(item?.attachedEvents.map(({ isDismissed }) => isDismissed)).toStrictEqual([
      true,
      false,
      false,
    ]);
    expect(item?.attachedEvents[0]).toMatchObject({
      description: 'Every outlet covered the player on the same day.',
      eventType: { id: MEDIA_STORM, name: 'Media storm' },
    });
  });

  it('[IHM-20] [BKT-18] [CL-BKT-23] shows an event played from the start of its game, at the instant of the read, and its request goes back behind the older ones', async () => {
    const { manual, in30Hours, in6Hours } = await threeRequests();
    await attach(in30Hours);
    await attach(in6Hours);
    expect([await timingsAt(IN_6_HOURS - 1), await timingsAt(IN_6_HOURS)]).toStrictEqual([
      [
        [in6Hours.id, 'upcoming'],
        [in30Hours.id, 'upcoming'],
        [manual.id, undefined],
      ],
      [
        [in30Hours.id, 'upcoming'],
        [manual.id, undefined],
        [in6Hours.id, 'played'],
      ],
    ]);
  });

  it('[BKT-18] [CL-BKT-23] gives the event of a player whose mapping is to establish its game, and moves it to the following game when that one is postponed', async () => {
    const teamId = await teamOf('1');
    const player = await insertUnmappedPlayer(db, { displayName: 'Zeno Quarry' });
    await db.insert(playerTeamChanges).values({
      playerId: player.id,
      changedAt: new Date(NOW - 5 * DAY),
      previousTeamId: null,
      newTeamId: teamId,
      origin: 'entered',
    });
    const request = await insertRequest(db, {
      playerId: player.id,
      overrides: { trigger: 'detection' },
    });
    const event = await attach(request);

    const [played] = await requestsAt(IN_30_HOURS);
    await db
      .update(games)
      .set({ status: 'postponed' })
      .where(and(eq(games.gameDayOn, '2026-11-09'), ofTeam(teamId)));
    const [moved] = await requestsAt(IN_30_HOURS);

    expect(played?.attachedEvents.map((shown) => seen(shown))).toStrictEqual([
      [event, 'played', IN_30_HOURS],
    ]);
    expect(moved?.attachedEvents.map((shown) => seen(shown))).toStrictEqual([
      [event, 'upcoming', NOV_13_START],
    ]);
  });

  it('[IHM-65] gives every request no attached event in Lot 1, oldest first, and reads none', async () => {
    const { manual, in30Hours, in6Hours } = await threeRequests();
    await attach(in30Hours);
    await attach(in6Hours);
    const statements: string[] = [];
    const logQuery = (query: string) => {
      statements.push(query);
    };
    Object.assign(db._.session, { logger: { logQuery } });

    const inLot1 = requestsIn(await todoList(db, 1));

    expect(inLot1.map(({ id, attachedEvents }) => [id, attachedEvents])).toStrictEqual([
      [manual.id, []],
      [in30Hours.id, []],
      [in6Hours.id, []],
    ]);
    expect(statements.filter((text) => text.includes(ATTACHED_EVENTS_TABLE))).toStrictEqual([]);
    // The lot that the list is given gates the reaction, whatever the reads below it gate.
    const gated = requestsIn(await lot2.todoList(db, 1));
    expect(gated.map(({ attachedEvents }) => attachedEvents)).toStrictEqual([[], [], []]);
  });
});
