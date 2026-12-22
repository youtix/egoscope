import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  backtestRequestEvents,
  backtestRequests,
  backtestRequestTypes,
  createTestDatabase,
  eventTypes,
  followedPlayers,
  games,
  journalEntries,
  outboxFacts,
  playerIndicators,
  teamSourceRefs,
} from '@/lib/db';
import { err, ok } from '@/lib/result';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertCalendarType,
  insertDetectedEvent,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type * as Backtests from '.';
import type { Database } from '@/lib/db';
import type { RequestRow, TypePeriod } from '@/lib/testing';
import type { EpochMs } from '@/lib/time';

// Sunday 8 November 2026, noon in New York and 18:00 in Paris, the owner's zone by default:
// 2026-27 is played up to the 7th, and team 1 plays next on the 10th, the 13th and the 16th,
// at 19:30 US Eastern (the league's README).
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const TODAY = '2026-11-08';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// An hour before now: the first game of team 1 after it is that of the 10th.
const BEFORE_NOV_10 = toEpochMs(NOW - HOUR);
// Wednesday 11 November, noon in Paris: the game of the 10th started at 00:30 UTC.
const AFTER_NOV_10_START = toEpochMs(Date.UTC(2026, 10, 11, 11, 0));
// Six hours after that start: the first game of team 1 after it is that of the 13th.
const BETWEEN_NOV_10_AND_13 = toEpochMs(Date.UTC(2026, 10, 11, 6, 30));
const NOV_10_START = toEpochMs(Date.UTC(2026, 10, 11, 0, 30));
const FEUD = 'player-feud';
const RUMOR = 'trade-rumor';
const RECORD = 'record-approach';
const PASS_ID = '0b9f3c1e-5a7d-4e62-8c14-7f2d9a6b3e05';
// The first game of team 1 in 2026-27, his first NBA game when it is known.
const FIRST_GAME_ON = '2026-10-20';
const P01 = leaguePlayerId('p01');
const P03 = leaguePlayerId('p03');

/** A type covered from his first season to the end of 2025-26. */
const covering = (eventTypeId: string): TypePeriod => ({
  eventTypeId,
  startOn: '2023-10-24',
  endOn: '2026-06-30',
});
/** A type that a new request asks over his whole career, his first NBA game unknown. */
const wholeCareer = (eventTypeId: string) => ({
  eventTypeId,
  startOn: null,
  endOn: TODAY,
  isRequested: true,
});
const open = ({ id, reference }: RequestRow) => ({ id, reference, created: false });
const linked = (requestId: number, eventId: number, at: EpochMs = NOW) => ({
  requestId,
  eventId,
  attachedAt: new Date(at),
});
const toDoFact = (backtestRequestId: number) => ({
  kind: 'backtest_request_to_do',
  backtestRequestId,
  deadlineGameId: null,
  playerEventId: null,
  passId: PASS_ID,
});
const deadlineFact = (
  backtestRequestId: number,
  deadlineGameId: number,
  playerEventId: number,
) => ({
  kind: 'backtest_request_deadline_changed',
  backtestRequestId,
  deadlineGameId,
  playerEventId,
  passId: PASS_ID,
});

/** The league's team 1. */
async function teamOne(db: Database): Promise<number> {
  const [team] = await db
    .select({ id: teamSourceRefs.teamId })
    .from(teamSourceRefs)
    .where(eq(teamSourceRefs.sourceTeamRef, '1'));
  return team?.id ?? 0;
}

/** The game that the league's team 1 plays on the US date `day`. */
async function gameOn(db: Database, day: string): Promise<number> {
  const teamId = await teamOne(db);
  const ofTeam = or(eq(games.homeTeamId, teamId), eq(games.awayTeamId, teamId));
  const [game] = await db
    .select({ id: games.id })
    .from(games)
    .where(and(eq(games.gameDayOn, day), ofTeam));
  return game?.id ?? 0;
}

describe('the routing of a detected event (Lot 2)', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let backtests: typeof Backtests;
  let db: Database;
  let restoreClock: () => void;

  // The module as a build of Lot 2 loads it, where the detections route their events.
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
    restoreClock = installFakeClock(fixedClock(NOW));
    await insertLeagueSeason(db, '2026-27');
    await insertPlayer(db, { overrides: { currentTeamId: await teamOne(db) } });
    await insertBoxScores(db, { playerId: P01, source: 'p01', season: '2026-27' });
    await insertEventType(db);
    await insertEventType(db, { id: FEUD, name: 'Player feud' });
    await insertEventType(db, { id: RUMOR, name: 'Trade rumor' });
    await insertEventType(db, { id: RECORD, name: 'Record approach' });
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A detected event of `playerId` of the type `eventTypeId`, dated `referenceAt`. */
  async function detect(eventTypeId: string, referenceAt = BEFORE_NOV_10, playerId = P01) {
    const overrides = {
      eventTypeId,
      sheetEventTypeId: eventTypeId,
      referenceAt: new Date(referenceAt),
    };
    const event = await insertDetectedEvent(db, { playerId, overrides });
    return event.id;
  }

  async function route(eventId: number) {
    return db.transaction(async (tx) =>
      backtests.routeDetectedEvent(tx, { eventId, passId: PASS_ID }),
    );
  }

  async function detectAndRoute(eventTypeId: string) {
    return route(await detect(eventTypeId));
  }

  /** A request to do of P01, asked by hand a day ago for the media storm. */
  async function requestToDo(): Promise<RequestRow> {
    return insertRequest(db, { playerId: P01, overrides: { createdAt: new Date(NOW - DAY) } });
  }

  /** Profiles P01 with the import of an empty result that covers `types` (BKT-10, BKT-23). */
  async function profile(types: readonly string[]) {
    const covered = types.map((type) => covering(type));
    const request = await insertRequest(db, { playerId: P01, types: covered });
    await insertImport(db, { request, covered, importedAt: new Date(NOW - 2 * DAY) });
  }

  /** Withdraws the types `ids` (TAX-10). */
  async function withdraw(ids: readonly string[]) {
    await db
      .update(eventTypes)
      .set({
        status: 'withdrawn',
        withdrawalReasonKind: 'entered',
        withdrawalReason: 'Too rare to research.',
      })
      .where(inArray(eventTypes.id, [...ids]));
  }

  /** Moves P01 to `status` and routes a new detected media storm of his. */
  async function routeAs(status: 'paused' | 'withdrawn') {
    await db.update(followedPlayers).set({ status }).where(eq(followedPlayers.id, P01));
    return detectAndRoute(MEDIA_STORM);
  }

  /** The requests to do. */
  async function requests() {
    return db
      .select({
        id: backtestRequests.id,
        reference: backtestRequests.reference,
        kind: backtestRequests.kind,
        trigger: backtestRequests.trigger,
        createdAt: backtestRequests.createdAt,
        rowVersion: backtestRequests.rowVersion,
      })
      .from(backtestRequests)
      .where(eq(backtestRequests.status, 'to_do'))
      .orderBy(asc(backtestRequests.id));
  }

  async function links() {
    return db
      .select({
        requestId: backtestRequestEvents.backtestRequestId,
        eventId: backtestRequestEvents.playerEventId,
        attachedAt: backtestRequestEvents.attachedAt,
      })
      .from(backtestRequestEvents)
      .orderBy(asc(backtestRequestEvents.playerEventId));
  }

  async function facts() {
    return db
      .select({
        kind: outboxFacts.kind,
        backtestRequestId: outboxFacts.backtestRequestId,
        deadlineGameId: outboxFacts.deadlineGameId,
        playerEventId: outboxFacts.playerEventId,
        passId: outboxFacts.passId,
      })
      .from(outboxFacts)
      .orderBy(asc(outboxFacts.id));
  }

  /** What the routing wrote: the requests to do, the links and the facts. */
  async function written() {
    return { requests: await requests(), links: await links(), facts: await facts() };
  }

  async function typesOf(requestId: number) {
    return db
      .select({
        eventTypeId: backtestRequestTypes.eventTypeId,
        startOn: backtestRequestTypes.periodStartOn,
        endOn: backtestRequestTypes.periodEndOn,
        isRequested: backtestRequestTypes.isRequested,
      })
      .from(backtestRequestTypes)
      .where(eq(backtestRequestTypes.backtestRequestId, requestId))
      .orderBy(asc(backtestRequestTypes.eventTypeId));
  }

  it('[BKT-03] [CA-BKT-04] [BKT-30] [TEL-09] [BKT-08] creates for an active player who is not profiled an initial request born of the detection, from his first NBA game, attached to the event, notified once in the pass, unjournaled, and urgent', async () => {
    await db.insert(playerIndicators).values({
      playerId: P01,
      indicatorSeason: '2026-27',
      gamesPlayedThisSeason: 0,
      firstNbaGameId: await gameOn(db, FIRST_GAME_ON),
      firstNbaGameOn: FIRST_GAME_ON,
      computedAt: new Date(NOW),
    });
    const eventId = await detect(MEDIA_STORM);

    const routed = await route(eventId);

    const { requests: toDo, ...rest } = await written();
    const [created] = toDo;
    const id = created?.id ?? 0;
    expect(routed).toStrictEqual(
      ok({
        routingCase: 'backtest_need',
        request: { id, reference: created?.reference, created: true },
        isTypeIncludable: false,
      }),
    );
    const journaled = await db
      .select()
      .from(journalEntries)
      .where(eq(journalEntries.backtestRequestId, id));
    const [named] = await db
      .select({ name: followedPlayers.displayName, prompt: backtestRequests.promptText })
      .from(backtestRequests)
      .innerJoin(followedPlayers, eq(followedPlayers.id, backtestRequests.playerId))
      .where(eq(backtestRequests.id, id));
    expect(named?.prompt).toContain(String(named?.name));
    expect({ created, types: await typesOf(id), ...rest, journaled }).toStrictEqual({
      created: {
        id,
        reference: created?.reference,
        kind: 'initial',
        trigger: 'detection',
        createdAt: new Date(NOW),
        rowVersion: 1,
      },
      types: [MEDIA_STORM, FEUD, RECORD, RUMOR].map((type) => ({
        ...wholeCareer(type),
        startOn: FIRST_GAME_ON,
      })),
      links: [linked(id, eventId)],
      facts: [toDoFact(id)],
      journaled: [],
    });
    expect(await backtests.rankedTodoRequests(db, NOW)).toMatchObject([
      {
        id,
        rank: 1,
        isUrgent: true,
        deadline: { kind: 'game', scheduledStartAt: NOV_10_START, isStartTimeTbd: false },
        nextGame: { gameId: await gameOn(db, '2026-11-10') },
      },
    ]);
  });

  it('[BKT-07] [BKT-18] [CA-BKT-05] [TEL-09] attaches a second detection to the request it created, creating none, with no message while the deadline stays and its row version unchanged; routing an event again changes nothing', async () => {
    const first = await detect(MEDIA_STORM);
    await route(first);
    const [created] = await requests();
    const second = await detect(MEDIA_STORM, toEpochMs(BEFORE_NOV_10 + HOUR));

    const routed = await route(second);
    const again = [await route(first), await route(second)];

    const id = created?.id ?? 0;
    expect(routed).toStrictEqual(
      ok({
        routingCase: 'backtest_need',
        request: { id, reference: created?.reference, created: false },
        isTypeIncludable: false,
      }),
    );
    expect(again).toStrictEqual([routed, routed]);
    expect(await written()).toStrictEqual({
      requests: [created],
      links: [linked(id, first), linked(id, second)],
      facts: [toDoFact(id)],
    });
  });

  it("[BKT-07] [BKT-18] [CA-BKT-05] [CL-BKT-28] [TEL-09] attaches a detection to the request to do of a player who is not profiled: its deadline and rank are recomputed from that request's events alone, each move of the deadline notified once", async () => {
    await insertPlayer(db, { source: 'p03' });
    const older = await insertRequest(db, {
      playerId: P03,
      overrides: { createdAt: new Date(NOW - 2 * DAY) },
    });
    // An event of another player, attached to his request: it gives P01's request no deadline.
    const elsewhere = await detect(MEDIA_STORM, BEFORE_NOV_10, P03);
    await route(elsewhere);
    const request = await requestToDo();
    const before = await backtests.rankedTodoRequests(db, NOW);
    const stored = await requests();

    const first = await detect(MEDIA_STORM);
    const routed = await route(first);
    const after = await requests();
    const ranked = await backtests.rankedTodoRequests(db, NOW);
    restoreClock();
    restoreClock = installFakeClock(fixedClock(AFTER_NOV_10_START));
    const later = await detect(MEDIA_STORM, BETWEEN_NOV_10_AND_13);
    await route(later);

    expect(routed).toStrictEqual(
      ok({ routingCase: 'backtest_need', request: open(request), isTypeIncludable: false }),
    );
    expect(before.map(({ id, rank, isUrgent }) => ({ id, rank, isUrgent }))).toStrictEqual([
      { id: older.id, rank: 1, isUrgent: false },
      { id: request.id, rank: 2, isUrgent: false },
    ]);
    expect(ranked).toMatchObject([
      { id: request.id, rank: 1, isUrgent: true, deadline: { scheduledStartAt: NOV_10_START } },
      { id: older.id, rank: 2, isUrgent: false },
    ]);
    expect(after).toStrictEqual(stored);
    expect({ links: await links(), facts: await facts() }).toStrictEqual({
      links: [
        linked(older.id, elsewhere),
        linked(request.id, first),
        linked(request.id, later, AFTER_NOV_10_START),
      ],
      facts: [
        deadlineFact(request.id, await gameOn(db, '2026-11-10'), first),
        deadlineFact(request.id, await gameOn(db, '2026-11-13'), later),
      ],
    });
  });

  it('[BKT-07] [BKT-15] [CL-BKT-08] tells whether the type of an attached event is missing from the request to do, which an update would include: a validated research type that it does not plan', async () => {
    const request = await requestToDo();
    await withdraw([RUMOR]);

    const routed = [
      await detectAndRoute(FEUD),
      await detectAndRoute(MEDIA_STORM),
      await detectAndRoute(RUMOR),
    ];

    const attached = (isTypeIncludable: boolean) =>
      ok({ routingCase: 'backtest_need', request: open(request), isTypeIncludable });
    expect(routed).toStrictEqual([attached(true), attached(false), attached(false)]);
  });

  it('[BKT-30] [BKT-04] [CA-BKT-15] [BKT-09] [TEL-09] creates for a profiled player whose coverage lacks the type a supplement over every uncovered research type, attached to the event, with no message of its own', async () => {
    await profile([MEDIA_STORM]);
    await insertCalendarType(db);
    const eventId = await detect(FEUD);

    const routed = await route(eventId);

    const { requests: toDo, ...rest } = await written();
    const [created] = toDo;
    const id = created?.id ?? 0;
    expect(routed).toStrictEqual(
      ok({
        routingCase: 'alert_sheet_type_not_covered',
        request: { id, reference: created?.reference, created: true },
        isTypeIncludable: false,
      }),
    );
    expect({ created, types: await typesOf(id), ...rest }).toStrictEqual({
      created: {
        id,
        reference: created?.reference,
        kind: 'supplement',
        trigger: 'detection',
        createdAt: new Date(NOW),
        rowVersion: 1,
      },
      types: [FEUD, RECORD, RUMOR].map((type) => wholeCareer(type)),
      links: [linked(id, eventId)],
      facts: [],
    });
  });

  it('[BKT-30] [BKT-07] [CL-BKT-28] [TEL-09] attaches the event of a type his coverage lacks to the request to do of a profiled player, with no message when the deadline moves', async () => {
    await profile([MEDIA_STORM]);
    const request = await requestToDo();
    const eventId = await detect(FEUD);

    const routed = await route(eventId);

    expect(routed).toStrictEqual(
      ok({
        routingCase: 'alert_sheet_type_not_covered',
        request: open(request),
        isTypeIncludable: true,
      }),
    );
    const { requests: toDo, ...rest } = await written();
    expect({ toDo: toDo.map(({ id }) => id), ...rest }).toStrictEqual({
      toDo: [request.id],
      links: [linked(request.id, eventId)],
      facts: [],
    });
  });

  it('[BKT-30] [CA-BKT-14] [CL-BKT-28] gives the event of a type that his coverage includes, after the import of an empty result, its alert sheet alone, with or without a request to do', async () => {
    await profile([MEDIA_STORM]);

    const alone = await detectAndRoute(MEDIA_STORM);
    await requestToDo();
    const besideRequest = await detectAndRoute(MEDIA_STORM);

    const alertSheet = ok({ routingCase: 'alert_sheet', request: null, isTypeIncludable: false });
    expect([alone, besideRequest]).toStrictEqual([alertSheet, alertSheet]);
    const { requests: toDo, ...rest } = await written();
    expect({ triggers: toDo.map(({ trigger }) => trigger), ...rest }).toStrictEqual({
      triggers: ['manual_action'],
      links: [],
      facts: [],
    });
  });

  it('[BKT-30] [CL-BKT-03] never routes a calendar-derived type by coverage: its event gets the alert sheet alone', async () => {
    await profile([MEDIA_STORM]);
    await insertCalendarType(db);

    const routed = await detectAndRoute(BIRTHDAY);

    expect(routed).toStrictEqual(
      ok({ routingCase: 'alert_sheet', request: null, isTypeIncludable: false }),
    );
    expect(await written()).toStrictEqual({ requests: [], links: [], facts: [] });
  });

  it('[CL-JOU-05] [BKT-03] asks for no request for a paused or withdrawn player: nothing is created, attached or notified', async () => {
    const routed = [await routeAs('paused'), await routeAs('withdrawn')];

    const noRequest = ok({ routingCase: 'backtest_need', request: null, isTypeIncludable: false });
    expect(routed).toStrictEqual([noRequest, noRequest]);
    expect(await written()).toStrictEqual({ requests: [], links: [], facts: [] });
  });

  it('[BKT-02] [BKT-08] creates no request when no research type is validated', async () => {
    const eventId = await detect(MEDIA_STORM);
    await withdraw([MEDIA_STORM, FEUD, RUMOR, RECORD]);

    const routed = await route(eventId);

    expect(routed).toStrictEqual(
      ok({ routingCase: 'backtest_need', request: null, isTypeIncludable: false }),
    );
    expect(await written()).toStrictEqual({ requests: [], links: [], facts: [] });
  });

  it('[BKT-30] refuses an identifier that names no detected event', async () => {
    const imported = await insertImport(db, { request: await requestToDo() });
    const historical = await insertHistoricalEvent(db, {
      playerId: P01,
      originImportId: imported.id,
    });

    const routed = [await route(historical.id), await route(historical.id + 1)];

    expect(routed).toStrictEqual([err('event_not_found'), err('event_not_found')]);
    expect(await written()).toStrictEqual({ requests: [], links: [], facts: [] });
  });

  it('[BKT-07] [BKT-03] attaches the event to the request to do that another creation wrote meanwhile (partial unique index)', async () => {
    // The other creation commits after this one found no request to do, before its insert.
    await db.execute(
      sql.raw(`create function create_elsewhere() returns trigger language plpgsql as $$
        begin
          insert into backtest_requests (reference, player_id, kind, trigger, created_on, prompt_text, prompt_produced_at)
            values ('REQ-2026-0900', '${P01}', 'initial', 'manual_action', '2026-11-08', 'Another prompt.', now());
          return new;
        end $$`),
    );
    await db.execute(sql`
      create trigger create_elsewhere after update on sequence_counters
      for each row execute function create_elsewhere()`);
    const eventId = await detect(MEDIA_STORM);

    const routed = await route(eventId);

    const { requests: toDo, ...rest } = await written();
    const id = toDo[0]?.id ?? 0;
    expect(routed).toStrictEqual(
      ok({
        routingCase: 'backtest_need',
        request: { id, reference: 'REQ-2026-0900', created: false },
        isTypeIncludable: true,
      }),
    );
    expect({ references: toDo.map(({ reference }) => reference), ...rest }).toStrictEqual({
      references: ['REQ-2026-0900'],
      links: [linked(id, eventId)],
      facts: [deadlineFact(id, await gameOn(db, '2026-11-10'), eventId)],
    });
  });
});
