import { asc, eq, sql } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  backtestRequestEvents,
  backtestRequests,
  createTestDatabase,
  games,
  outboxFacts,
  playerIndicators,
  teamSourceRefs,
} from '@/lib/db';
import { ok } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertDetectedEvent,
  insertEventType,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { requestingPlayer } from './detection-player';

import type * as Backtests from '.';
import type { Database, Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

// Sunday 8 November 2026, noon in New York: team 1 of the league plays next on the 10th, the
// 13th and the 16th, at 19:30 US Eastern.
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const BEFORE_NOV_10 = toEpochMs(Date.UTC(2026, 10, 8, 16, 0));
// The game of the 10th starts on the 11th at 00:30 UTC; the next one is that of the 13th.
const BETWEEN_NOV_10_AND_13 = toEpochMs(Date.UTC(2026, 10, 11, 6, 30));
const AFTER_NOV_10_START = toEpochMs(Date.UTC(2026, 10, 11, 11, 0));
const FIRST_GAME_ON = '2026-10-20';
const PASS_ID = '0b9f3c1e-5a7d-4e62-8c14-7f2d9a6b3e05';
const P01 = leaguePlayerId('p01');
const NAME = 'Zeke Marlow';
const LOCK = {
  query:
    'select "id", "status" from "followed_players" where "followed_players"."id" in ($1) order by "followed_players"."id" asc for share',
  params: [P01],
};

type Statement = Readonly<{ query: string; params: readonly unknown[] }>;
type Sequence = Readonly<{ requestId: number; gameId: number; laterEventId: number }>;

/** The two facts of the sequence of TEL-18, as its pass emits them. */
const factsInPass = ({ requestId, gameId, laterEventId }: Sequence) => [
  {
    kind: 'backtest_request_to_do',
    backtestRequestId: requestId,
    deadlineGameId: null,
    playerEventId: null,
    passId: PASS_ID,
  },
  {
    kind: 'backtest_request_deadline_changed',
    backtestRequestId: requestId,
    deadlineGameId: gameId,
    playerEventId: laterEventId,
    passId: PASS_ID,
  },
];

/** Notes every statement that `session` sends from now on, as its query logger receives it. */
function recordStatements(session: Transaction, statements: Statement[]): void {
  Object.assign(session._.session, {
    logger: {
      logQuery: (query: string, params: readonly unknown[]) => {
        statements.push({ query, params });
      },
    },
  });
}

describe('the player of a detected event (Lot 2)', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let backtests: typeof Backtests;
  let db: Database;
  let teamId: number;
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
    const [team] = await db
      .select({ id: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, '1'));
    teamId = team?.id ?? 0;
    await insertPlayer(db, { overrides: { displayName: NAME, currentTeamId: teamId } });
    await insertBoxScores(db, { playerId: P01, source: 'p01', season: '2026-27' });
    await insertEventType(db);
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A detected media storm of P01, dated `referenceAt`. */
  async function detect(referenceAt: EpochMs = BEFORE_NOV_10): Promise<number> {
    const overrides = { referenceAt: new Date(referenceAt) };
    const event = await insertDetectedEvent(db, { playerId: P01, overrides });
    return event.id;
  }

  /** The home or away game of team 1 on the US date `day`. */
  async function gameOn(day: string): Promise<number> {
    const played = await db.select().from(games).where(eq(games.gameDayOn, day));
    const game = played.find((row) => [row.homeTeamId, row.awayTeamId].includes(teamId));
    return game?.id ?? 0;
  }

  /** Routes the event `eventId` in a pass, and the statements that it sends. */
  async function routeRecorded(eventId: number) {
    const statements: Statement[] = [];
    const routed = await db.transaction(async (tx) => {
      recordStatements(tx, statements);
      return backtests.routeDetectedEvent(tx, { eventId, passId: PASS_ID });
    });
    return { routed, statements };
  }

  /** What the routing wrote: the requests, the links and the facts. */
  async function written() {
    return {
      requests: await db
        .select({
          id: backtestRequests.id,
          kind: backtestRequests.kind,
          trigger: backtestRequests.trigger,
          status: backtestRequests.status,
        })
        .from(backtestRequests),
      links: await db
        .select({
          requestId: backtestRequestEvents.backtestRequestId,
          eventId: backtestRequestEvents.playerEventId,
          attachedAt: backtestRequestEvents.attachedAt,
        })
        .from(backtestRequestEvents)
        .orderBy(asc(backtestRequestEvents.playerEventId)),
      facts: await db
        .select({
          kind: outboxFacts.kind,
          backtestRequestId: outboxFacts.backtestRequestId,
          deadlineGameId: outboxFacts.deadlineGameId,
          playerEventId: outboxFacts.playerEventId,
          passId: outboxFacts.passId,
        })
        .from(outboxFacts)
        .orderBy(asc(outboxFacts.id)),
    };
  }

  it('[JOU-19] [CL-BKT-32] locks the player’s row for share right after it reads the event, before it reads the request to do and before it writes', async () => {
    const eventId = await detect();

    const { routed, statements } = await routeRecorded(eventId);

    expect(routed).toMatchObject({ ok: true, value: { request: { created: true } } });
    const [read, lock, ...rest] = statements;
    expect(read?.query).toContain(' from "events" ');
    expect(read?.params).toStrictEqual([eventId, 'detected']);
    expect(lock).toStrictEqual(LOCK);
    expect(rest.map(({ query }) => query)).toStrictEqual(
      expect.arrayContaining([
        expect.stringContaining(' from "backtest_requests" '),
        expect.stringContaining('insert into "backtest_requests" '),
        expect.stringContaining('insert into "backtest_request_events" '),
        expect.stringContaining('insert into "outbox_facts" '),
      ]),
    );
  });

  it('[CL-BKT-32] [CL-BKT-28] takes the same lock at the same place for the event of a covered type, which gets its alert sheet alone', async () => {
    const covered = [{ eventTypeId: MEDIA_STORM, startOn: '2023-10-24', endOn: '2026-06-30' }];
    const request = await insertRequest(db, { playerId: P01, types: covered });
    await insertImport(db, { request, covered });

    const { routed, statements } = await routeRecorded(await detect());

    expect(routed).toStrictEqual(
      ok({ routingCase: 'alert_sheet', request: null, isTypeIncludable: false }),
    );
    expect(statements[1]).toStrictEqual(LOCK);
  });

  it('[JOU-19] [BKT-03] [CL-JOU-05] creates, attaches and notifies nothing for a player whose withdrawal lands between the read of the event and the lock', async () => {
    const eventId = await detect();
    // One connection cannot run the withdrawal beside the routing: a policy on the events
    // plays it as the routing reads the event, whose statement still sees the player active.
    for (const statement of [
      sql`create role lock_watcher`,
      sql`grant usage on schema public to lock_watcher`,
      sql`grant all on all tables in schema public to lock_watcher`,
      sql`grant all on all sequences in schema public to lock_watcher`,
      sql`alter table events enable row level security`,
      sql.raw(`create function withdraw_elsewhere() returns boolean language plpgsql as $$
        begin
          update followed_players set status = 'withdrawn'
            where id = '${P01}' and status <> 'withdrawn';
          return true;
        end $$`),
      sql`create policy withdrawn_elsewhere on events using (withdraw_elsewhere())`,
    ]) {
      await db.execute(statement);
    }

    const routed = await db.transaction(async (tx) => {
      await tx.execute(sql`set local role lock_watcher`);
      return backtests.routeDetectedEvent(tx, { eventId, passId: PASS_ID });
    });

    expect(routed).toStrictEqual(
      ok({ routingCase: 'backtest_need', request: null, isTypeIncludable: false }),
    );
    expect(await written()).toStrictEqual({ requests: [], links: [], facts: [] });
  });

  it.each([
    { play: 'in a pass, with its two facts', passId: PASS_ID, factsOf: factsInPass },
    { play: 'without a pass, with no fact', passId: undefined, factsOf: () => [] },
  ])(
    '[TEL-18] [CL-ALE-09] creates the request of a first event, then attaches a later one that moves its deadline, $play',
    async ({ passId, factsOf }) => {
      const route = async (eventId: number) =>
        db.transaction(async (tx) => backtests.routeDetectedEvent(tx, { eventId, passId }));
      const first = await detect();
      const created = await route(first);
      restoreClock();
      restoreClock = installFakeClock(fixedClock(AFTER_NOV_10_START));
      const later = await detect(BETWEEN_NOV_10_AND_13);
      const attached = await route(later);

      const [request] = await db
        .select({ id: backtestRequests.id, reference: backtestRequests.reference })
        .from(backtestRequests);
      const id = request?.id ?? 0;
      const answer = (isCreated: boolean) =>
        ok({
          routingCase: 'backtest_need',
          request: { id, reference: request?.reference, created: isCreated },
          isTypeIncludable: false,
        });
      expect([created, attached]).toStrictEqual([answer(true), answer(false)]);
      const gameId = await gameOn('2026-11-13');
      expect(await written()).toStrictEqual({
        requests: [{ id, kind: 'initial', trigger: 'detection', status: 'to_do' }],
        links: [
          { requestId: id, eventId: first, attachedAt: new Date(NOW) },
          { requestId: id, eventId: later, attachedAt: new Date(AFTER_NOV_10_START) },
        ],
        facts: factsOf({ requestId: id, gameId, laterEventId: later }),
      });
    },
  );

  it('[JOU-19] [BKT-03] [CL-JOU-05] gives the player of a request, with their first NBA game, for the status active alone, and none when their row is gone', async () => {
    await db.insert(playerIndicators).values({
      playerId: P01,
      indicatorSeason: '2026-27',
      gamesPlayedThisSeason: 0,
      firstNbaGameId: await gameOn(FIRST_GAME_ON),
      firstNbaGameOn: FIRST_GAME_ON,
      computedAt: new Date(NOW),
    });

    const player = { playerId: P01, displayName: NAME };
    const judged = await db.transaction(async (tx) => [
      await requestingPlayer(tx, player, 'active'),
      await requestingPlayer(tx, player, 'paused'),
      await requestingPlayer(tx, player, 'withdrawn'),
      await requestingPlayer(tx, player, undefined),
    ]);

    expect(judged).toStrictEqual([
      { id: P01, displayName: NAME, firstNbaGameOn: FIRST_GAME_ON },
      undefined,
      undefined,
      undefined,
    ]);
  });
});
