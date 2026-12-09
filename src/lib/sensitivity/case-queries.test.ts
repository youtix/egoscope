import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  boxScores,
  caseReviewFlags,
  cases,
  createTestDatabase,
  games,
  playerTeamChanges,
  teamSourceRefs,
} from '@/lib/db';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertDetectedEvent,
  insertPlayer,
  leaguePlayerId,
  MEDIA_STORM,
  playerWithEveryStatus,
  profiledPlayer,
} from '@/lib/testing';
import { endOfDayPacific, fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { caseOfEvent, listCases, reviewFlags } from './case-queries';

import type { CaseLine } from './case-queries';
import type { Database } from '@/lib/db';
import type { PlayerWithEveryStatus } from '@/lib/testing';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
const HOUR_MS = 3_600_000;
const P01 = leaguePlayerId('p01');
const ANY_ID: unknown = expect.any(Number);

/** The one item of `items`, which the test expects. */
function only<T>(items: readonly T[]): T {
  const [item] = items;
  if (item === undefined || items.length > 1) {
    throw new Error(`Expected one item, found ${String(items.length)}.`);
  }
  return item;
}

/** The stored identifier of the league's team, or game, that the source names `ref`. */
async function storedId(db: Database, of: 'team' | 'game', ref: string): Promise<number> {
  const rows =
    of === 'team'
      ? await db
          .select({ id: teamSourceRefs.teamId })
          .from(teamSourceRefs)
          .where(eq(teamSourceRefs.sourceTeamRef, ref))
      : await db.select({ id: games.id }).from(games).where(eq(games.sourceGameRef, ref));
  return only(rows).id;
}

describe('the case lists', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let world: PlayerWithEveryStatus;
  let close: () => Promise<void>;

  beforeAll(async () => {
    const database = await createTestDatabase();
    const restoreClock = installFakeClock(fixedClock(AT));
    db = database.db;
    world = await playerWithEveryStatus(db, await profiledPlayer(db));
    close = async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);
  afterAll(async () => close());

  it('[SEN-07] [SEN-40] [IHM-24] groups a profile’s cases by status, each with its reason or criteria, its events and its measurement', async () => {
    const groups = await listCases(db, { playerId: P01, eventTypeId: MEDIA_STORM });

    expect(groups.measured.map(({ id }) => id)).toStrictEqual(
      world.profiled.cases.map(({ id }) => id),
    );
    expect(groups.excluded).toMatchObject([
      {
        id: world.excluded.id,
        status: 'excluded',
        statusReason: null,
        criteria: ['unusual_stakes'],
      },
    ]);
    expect(groups.notMeasurable).toStrictEqual([
      {
        id: world.notMeasurable.id,
        playerId: P01,
        eventTypeId: MEDIA_STORM,
        origin: 'historical',
        status: 'not_measurable',
        statusReason: 'season_not_covered',
        criteria: [],
        events: [
          {
            id: ANY_ID,
            origin: 'historical',
            referenceDateOn: '2024-01-15',
            referenceAt: null,
            description: 'Every outlet covered the player on the same day.',
          },
        ],
        referenceInstantAt: endOfDayPacific(toIsoDate('2024-01-15')),
        referenceInstantOrigin: 'date_only',
        measuredGame: null,
        minutes: null,
        performanceIndex: null,
        baseline: {
          season: null,
          phase: null,
          gameCount: null,
          mean: null,
          standardDeviation: null,
          status: null,
          isPartial: null,
        },
        normalizedGap: null,
        gapStatus: null,
      },
    ]);
    expect(groups.awaitingGame).toMatchObject([
      { id: world.awaiting.id, statusReason: 'precedence_to_verify', measuredGame: null },
    ]);
  });

  it('[SEN-07] [IHM-24] gives a valid case its event date, reference instant, measured game with its opponent of that season, minutes, index, baseline and gap', async () => {
    const groups = await listCases(db, { playerId: P01, eventTypeId: MEDIA_STORM });
    const first = only(world.profiled.cases.slice(0, 1));
    const event = only(world.profiled.events.slice(0, 1));
    const game = only(
      await db
        .select()
        .from(games)
        .where(eq(games.id, first.measuredGameId ?? 0)),
    );

    expect(groups.measured[0]).toStrictEqual({
      id: first.id,
      playerId: P01,
      eventTypeId: MEDIA_STORM,
      origin: 'historical',
      status: 'measured',
      statusReason: null,
      criteria: [],
      events: [
        {
          id: event.id,
          origin: 'historical',
          referenceDateOn: event.referenceDateOn,
          referenceAt: null,
          description: 'Every outlet covered the player on the same day.',
        },
      ],
      referenceInstantAt: first.referenceInstantAt?.getTime(),
      referenceInstantOrigin: 'date_only',
      measuredGame: {
        id: game.id,
        gameDay: game.gameDayOn,
        scheduledStartAt: game.scheduledStartAt.getTime(),
        isStartTimeTbd: false,
        season: '2024-25',
        opponent: { location: 'Seaport', name: 'Gulls', abbreviation: 'SPG' },
      },
      minutes: first.measuredMinutes,
      performanceIndex: first.performanceIndex,
      baseline: {
        season: '2024-25',
        phase: 'regular_season',
        gameCount: 9,
        mean: first.baselineMean,
        standardDeviation: first.baselineStandardDeviation,
        status: first.baselineStatus,
        isPartial: false,
      },
      normalizedGap: first.normalizedGap,
      gapStatus: first.gapStatus,
    });
  });

  it('[SEN-21] [SEN-40] filters the cases by origin: the tracked birthday case, known in advance, without a reference instant', async () => {
    await expect(
      listCases(db, { playerId: P01, eventTypeId: MEDIA_STORM }, { origin: 'tracked' }),
    ).resolves.toStrictEqual({ measured: [], excluded: [], notMeasurable: [], awaitingGame: [] });
    const birthday = await listCases(
      db,
      { playerId: P01, eventTypeId: BIRTHDAY },
      { origin: 'tracked' },
    );

    expect(birthday.awaitingGame).toMatchObject([
      {
        id: world.birthday.tracked.id,
        origin: 'tracked',
        statusReason: 'game_not_played_yet',
        referenceInstantAt: null,
        referenceInstantOrigin: 'known_in_advance',
        events: [{ origin: 'calendar', referenceDateOn: '2026-10-26', referenceAt: null }],
        // No line yet: his team at the game, the home team, from his team history.
        measuredGame: {
          id: world.birthday.gameId,
          gameDay: '2026-10-26',
          season: '2026-27',
          opponent: { location: 'Redstone', name: 'Comets', abbreviation: 'RSC' },
        },
      },
    ]);
    const historical = await listCases(db, { eventTypeId: MEDIA_STORM }, { origin: 'historical' });
    expect(historical.measured).toHaveLength(7);
  });

  it('[SEN-28] [SEN-40] lists a trend’s cases over every player', async () => {
    const other = await insertPlayer(db, { source: 'p04' });
    const tracked = await db
      .insert(cases)
      .values({
        playerId: other.id,
        eventTypeId: MEDIA_STORM,
        origin: 'tracked',
        status: 'awaiting_game',
        statusReason: 'statistics_pending',
        referenceInstantOrigin: 'known_instant',
        referenceInstantAt: new Date(AT),
      })
      .returning();
    const detected = await insertDetectedEvent(db, {
      playerId: other.id,
      overrides: { caseId: tracked[0]?.id },
    });

    const groups = await listCases(db, { eventTypeId: MEDIA_STORM });

    expect(
      groups.awaitingGame.map(({ playerId, statusReason }) => ({ playerId, statusReason })),
    ).toStrictEqual([
      { playerId: P01, statusReason: 'precedence_to_verify' },
      { playerId: other.id, statusReason: 'statistics_pending' },
    ]);
    expect(groups.awaitingGame[1]?.events).toStrictEqual([
      {
        id: detected.id,
        origin: 'detected',
        referenceDateOn: null,
        referenceAt: AT,
        description: 'Every outlet covered the player on the same day.',
      },
    ]);
    await expect(caseOfEvent(db, detected.id)).resolves.toMatchObject({ id: tracked[0]?.id });
  });

  it('[SEN-05] gives the case that holds an event, and none for an event outside any case or unknown', async () => {
    const [event] = world.profiled.events;
    const loose = await insertDetectedEvent(db, { playerId: P01 });

    await expect(caseOfEvent(db, event?.id ?? 0)).resolves.toMatchObject({
      id: event?.caseId,
      status: 'measured',
    });
    await expect(caseOfEvent(db, world.birthday.event.id)).resolves.toMatchObject({
      id: world.birthday.tracked.id,
      origin: 'tracked',
    });
    await expect(caseOfEvent(db, loose.id)).resolves.toBeNull();
    await expect(caseOfEvent(db, 0)).resolves.toBeNull();
  });

  it('[SEN-16] [SEN-17] [IHM-20] [CL-SEN-11] lists the review flags not acknowledged, oldest first, with their case, player and game day', async () => {
    const [first, second] = world.profiled.cases;
    const flagOf = (row: typeof first, raisedAt: number, acknowledgedAt: number | null) => ({
      caseId: row?.id ?? 0,
      flag: 'first_game_with_new_team' as const,
      measuredGameId: row?.measuredGameId ?? 0,
      raisedAt: new Date(raisedAt),
      acknowledgedAt: acknowledgedAt === null ? null : new Date(acknowledgedAt),
    });
    const raised = await db
      .insert(caseReviewFlags)
      .values([
        flagOf(second, AT, null),
        flagOf(first, AT - HOUR_MS, null),
        { ...flagOf(first, AT, AT), flag: 'ejection' },
      ])
      .returning();
    const [game] = await db
      .select()
      .from(games)
      .where(eq(games.id, second?.measuredGameId ?? 0));

    const flags = await reviewFlags(db);

    expect(flags.map(({ id }) => id)).toStrictEqual([raised[1]?.id, raised[0]?.id]);
    expect(flags[1]).toStrictEqual({
      id: raised[0]?.id,
      caseId: second?.id,
      playerId: P01,
      playerName: 'Ansel Varga',
      eventTypeId: MEDIA_STORM,
      flag: 'first_game_with_new_team',
      measuredGameId: second?.measuredGameId,
      gameDay: game?.gameDayOn,
      raisedAt: AT,
    });
  });

  describe('the opponent of a game that his line does not name his team in', () => {
    // An invented player who joined the league's team 1 on 21 October 2026 and moved to
    // its team 2 on 28 October, as the player file observed, with a case awaiting each of
    // four games of 2026-27, the placeholder of an unavailable sheet standing for his line
    // of the game of 1 November.
    const P05 = leaguePlayerId('p05');
    let awaiting: readonly CaseLine[];

    beforeAll(async () => {
      await insertPlayer(db, { source: 'p05' });
      const [first, second] = [await storedId(db, 'team', '1'), await storedId(db, 'team', '2')];
      await db.insert(playerTeamChanges).values([
        {
          playerId: P05,
          changedAt: new Date(Date.UTC(2026, 9, 21)),
          newTeamId: first,
          origin: 'observed',
        },
        {
          playerId: P05,
          changedAt: new Date(Date.UTC(2026, 9, 28)),
          previousTeamId: first,
          newTeamId: second,
          origin: 'observed',
        },
      ]);
      const refs = ['2026-27:r01:h1', '2026-27:r05:h2', '2026-27:r06:h6', '2026-27:r07:h1'];
      const gameIds = await Promise.all(refs.map(async (ref) => storedId(db, 'game', ref)));
      await db.insert(cases).values(
        gameIds.map((measuredGameId) => ({
          playerId: P05,
          eventTypeId: BIRTHDAY,
          origin: 'tracked' as const,
          status: 'awaiting_game' as const,
          statusReason: 'game_not_played_yet' as const,
          referenceInstantOrigin: 'known_in_advance' as const,
          measuredGameId,
        })),
      );
      await db.insert(boxScores).values({
        playerId: P05,
        gameId: gameIds[1] ?? 0,
        statsSource: 'sportsdataverse_espn',
        sourcePlayerRef: 'p05',
        status: 'unavailable',
        hasRoundedMinutes: false,
        fetchedAt: new Date(AT),
      });
      ({ awaitingGame: awaiting } = await listCases(db, { playerId: P05, eventTypeId: BIRTHDAY }));
    }, DATABASE_TEST_TIMEOUT_MS);

    const opponentsOn = (days: readonly string[]) =>
      awaiting
        .filter(({ measuredGame }) => days.includes(measuredGame?.gameDay ?? ''))
        .map(({ measuredGame }) => [measuredGame?.gameDay, measuredGame?.opponent]);

    it('[SEN-40] [IHM-24] [CL-STA-05] names the opponent of his new team after a recorded change of team, home or away, his line a placeholder or missing', () => {
      expect(opponentsOn(['2026-11-01', '2026-11-07'])).toStrictEqual([
        ['2026-11-01', { location: 'Redstone', name: 'Comets', abbreviation: 'RSC' }],
        ['2026-11-07', { location: 'Harbor City', name: 'Herons', abbreviation: 'HCH' }],
      ]);
    });

    it('[SEN-40] [CL-STA-05] names no opponent of a game none of whose teams is his at its start, before he joined or after he left', () => {
      expect(awaiting.map(({ measuredGame }) => measuredGame?.gameDay)).toStrictEqual([
        '2026-10-20',
        '2026-11-01',
        '2026-11-04',
        '2026-11-07',
      ]);
      expect(opponentsOn(['2026-10-20', '2026-11-04'])).toStrictEqual([
        ['2026-10-20', null],
        ['2026-11-04', null],
      ]);
    });

    it('[SEN-40] [CL-STA-05] names the opponent of the team he joins at the very start of a game, not of the team he leaves then', async () => {
      // Another invented player, with team 2 from 21 October 2026, who moves to team 1 at
      // the exact scheduled start of the game of 7 November, team 1 at home against team 2.
      const P06 = leaguePlayerId('p06');
      await insertPlayer(db, { source: 'p06' });
      const [first, second] = [await storedId(db, 'team', '1'), await storedId(db, 'team', '2')];
      const measuredGameId = await storedId(db, 'game', '2026-27:r07:h1');
      const { startAt } = only(
        await db
          .select({ startAt: games.scheduledStartAt })
          .from(games)
          .where(eq(games.id, measuredGameId)),
      );
      await db.insert(playerTeamChanges).values([
        {
          playerId: P06,
          changedAt: new Date(Date.UTC(2026, 9, 21)),
          newTeamId: second,
          origin: 'observed',
        },
        {
          playerId: P06,
          changedAt: startAt,
          previousTeamId: second,
          newTeamId: first,
          origin: 'observed',
        },
      ]);
      await db.insert(cases).values({
        playerId: P06,
        eventTypeId: BIRTHDAY,
        origin: 'tracked',
        status: 'awaiting_game',
        statusReason: 'game_not_played_yet',
        referenceInstantOrigin: 'known_in_advance',
        measuredGameId,
      });

      const { awaitingGame } = await listCases(db, { playerId: P06, eventTypeId: BIRTHDAY });

      expect(
        awaitingGame.map(({ measuredGame }) => [measuredGame?.gameDay, measuredGame?.opponent]),
      ).toStrictEqual([
        ['2026-11-07', { location: 'Pine Valley', name: 'Lynx', abbreviation: 'PVL' }],
      ]);
    });
  });
});
