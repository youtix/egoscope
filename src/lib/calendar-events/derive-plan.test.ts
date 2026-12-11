import assert from 'node:assert/strict';

import { and, eq, or } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestDatabase, events, games, teamSeasons, teamSourceRefs } from '@/lib/db';
import { createCalendarDerived } from '@/lib/events';
import { calendarInputs } from '@/lib/games';
import { err } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertCalendarType,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { birthdayOf, derivedTypes, planType, scheduleFrame } from './derive-plan';

import type { PlanRun } from './derive-plan';
import type { Database } from '@/lib/db';
import type { CalendarInputs } from '@/lib/games';
import type { Birthday } from '@/lib/stats-engine';
import type { LeaguePlayer } from '@/lib/testing';

// Whether the statistics source is configured, which a test turns off.
const source = vi.hoisted(() => ({ isConfigured: true }));

vi.mock(import('@/lib/games'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    firstCoveredSeason: () =>
      source.isConfigured
        ? original.firstCoveredSeason()
        : err({ kind: 'not_configured' } as const),
  };
});

// 9 November 2026, noon UTC: the league's 2026-27 has played its games before the 8th,
// and his team's next game is on the 10th.
const NOW = toEpochMs(Date.UTC(2026, 10, 9, 12));
const DAY_MS = 86_400_000;
const BIRTHDAY_GAME_DAY = '2026-10-26';
const NEXT_GAME_DAY = '2026-11-10';
const ON_NEXT_GAME_DAY = { month: 11, day: 10 };
// The first invented player's own birthday, 26 October, and a day on which no game is played.
const HIS_BIRTHDAY = { month: 10, day: 26 };
const NO_GAME_DAY = { month: 1, day: 1 };
const FORMER_TEAM = 'former-team';
// 1 September 2026: the league's 2025-26 is over.
const AFTER_2025_26 = toEpochMs(Date.UTC(2026, 8, 1, 12));

describe('the plan of a calendar derivation', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    source.isConfigured = true;
    const restoreClock = installFakeClock(fixedClock(NOW));
    const database = await createTestDatabase();
    db = database.db;
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The team that the source names `ref`. */
  async function teamOf(ref: string): Promise<number> {
    const [row] = await db
      .select({ id: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, ref));
    assert.ok(row, `team ${ref}`);
    return row.id;
  }

  /** The game of the Herons, the team of the first invented player, on `day`. */
  async function heronsGameOn(day: string): Promise<number> {
    const team = await teamOf('1');
    const ofTeam = or(eq(games.homeTeamId, team), eq(games.awayTeamId, team));
    const [row] = await db
      .select({ id: games.id })
      .from(games)
      .where(and(eq(games.gameDayOn, day), ofTeam));
    assert.ok(row, `the game of the Herons on ${day}`);
    return row.id;
  }

  /** The followed player `league` with his box scores of `season`. */
  async function follow(league: LeaguePlayer, season: string) {
    const player = await insertPlayer(db, { source: league });
    await insertBoxScores(db, { playerId: player.id, source: league, season });
    return { id: player.id, displayName: player.displayName, birthday: birthdayOf(player) };
  }

  type Followed = Awaited<ReturnType<typeof follow>>;

  /** `player` as the plan reads him, born on `birthday`, his inputs read now unless given. */
  async function planned(player: Followed, birthday: Birthday | null, inputs?: CalendarInputs) {
    return { ...player, birthday, inputs: inputs ?? (await calendarInputs(db, player.id)) };
  }

  /** The event that the derivation would have created for `gameId`. */
  async function derive(playerId: string, eventTypeId: string, gameId: number): Promise<number> {
    const created = await db.transaction(async (tx) =>
      createCalendarDerived(tx, {
        playerId,
        eventTypeId,
        sheetVersionNumber: 1,
        derivedGameId: gameId,
        description: { template: 'birthday', player: 'A player' },
      }),
    );
    assert.ok(created.ok);
    return created.value.playerEvent.playerEventId;
  }

  /** The type `typeId` and the seasons as the derivation reads them at `at`. */
  async function typeAndFrame(typeId: string | null, at: number) {
    const [type] = await derivedTypes(db, typeId);
    assert.ok(type);
    const frame = await scheduleFrame(db, toEpochMs(at));
    assert.ok(frame);
    return { type, frame };
  }

  describe('of his birthday games', () => {
    let player: Followed;
    let birthdayGame: number;
    let nextGame: number;
    const full: PlanRun = { kind: 'full', at: NOW, hasMappingChanged: false };
    const regular = (previousRunAt: number | null, nextGameId: number | null): PlanRun => ({
      kind: 'regular',
      at: NOW,
      hasMappingChanged: false,
      previousRunAt: previousRunAt === null ? null : toEpochMs(previousRunAt),
      nextGameId,
    });
    /** A full or a regular run at `at`, the regular one after a run the day before now. */
    const runAt = (at: number, kind: 'full' | 'regular'): PlanRun =>
      kind === 'full'
        ? { ...full, at: toEpochMs(at) }
        : { ...regular(NOW - DAY_MS, null), at: toEpochMs(at) };

    beforeEach(async () => {
      await insertCalendarType(db);
      await insertLeagueSeason(db, '2026-27');
      player = await follow('p01', '2026-27');
      birthdayGame = await heronsGameOn(BIRTHDAY_GAME_DAY);
      nextGame = await heronsGameOn(NEXT_GAME_DAY);
    }, DATABASE_TEST_TIMEOUT_MS);

    /** The plan of the birthday type for him, born on `birthday`, by `run`. */
    async function plan(run: PlanRun, birthday: Birthday | null = HIS_BIRTHDAY) {
      const { type, frame } = await typeAndFrame(null, NOW);
      return planType(db, { player: await planned(player, birthday), type, run, frame });
    }

    it('[CL-JOU-16] reads his birthday from both columns, and none when one is empty', () => {
      expect(player.birthday).toStrictEqual(HIS_BIRTHDAY);
      expect(birthdayOf({ birthdayMonth: 10, birthdayDay: null })).toBeNull();
      expect(birthdayOf({ birthdayMonth: null, birthdayDay: 26 })).toBeNull();
    });

    it('[CL-TAX-19] [CL-TAX-20] lists the validated calendar-derived types only, or the one asked', async () => {
      await insertEventType(db, {
        id: FORMER_TEAM,
        calendarDerivation: 'former_team',
        knownInAdvance: true,
        status: 'proposed',
      });
      // A validated research type, which no calendar derives.
      const research = await insertEventType(db);
      await expect(derivedTypes(db, research.id)).resolves.toStrictEqual([]);

      await expect(derivedTypes(db, null)).resolves.toStrictEqual([
        { id: 'birthday', mark: 'birthday', versionNumber: 1 },
      ]);
      await expect(derivedTypes(db, FORMER_TEAM)).resolves.toStrictEqual([]);
      await expect(derivedTypes(db, 'birthday')).resolves.toHaveLength(1);
    });

    it('[CL-STA-22] [CL-STA-24] reads the spans and the seasons not "not covered", and nothing while the source is not configured', async () => {
      await insertLeagueSeason(db, '2023-24');

      const frame = await scheduleFrame(db, NOW);

      expect(frame?.seasons.map(({ season }) => season)).toStrictEqual(['2023-24', '2026-27']);
      expect(frame?.coveredSeasons).toStrictEqual(['2026-27']);
      source.isConfigured = false;
      await expect(scheduleFrame(db, NOW)).resolves.toBeNull();
    });

    it('[CL-TAX-18] [CL-TAX-19] [CL-DSN-20] derives in a full run his started birthday game, written with his name, and no game to come', async () => {
      await expect(plan(full)).resolves.toStrictEqual({
        kind: 'ready',
        creations: [
          {
            gameId: birthdayGame,
            gameDayOn: BIRTHDAY_GAME_DAY,
            description: { template: 'birthday', player: player.displayName },
          },
        ],
        drops: [],
        restamps: [],
      });
      await expect(plan(full, ON_NEXT_GAME_DAY)).resolves.toMatchObject({ creations: [] });
    });

    it.each([
      {
        what: 'a game started since his previous run',
        birthday: HIS_BIRTHDAY,
        previousRunAt: NOW - 20 * DAY_MS,
        day: BIRTHDAY_GAME_DAY,
      },
      {
        what: 'his next game',
        birthday: ON_NEXT_GAME_DAY,
        previousRunAt: NOW - DAY_MS,
        day: NEXT_GAME_DAY,
      },
      {
        what: 'every started game when he was never derived',
        birthday: HIS_BIRTHDAY,
        previousRunAt: null,
        day: BIRTHDAY_GAME_DAY,
      },
      {
        what: 'his next game when he was never derived',
        birthday: ON_NEXT_GAME_DAY,
        previousRunAt: null,
        day: NEXT_GAME_DAY,
      },
    ] as const)(
      '[CL-TAX-19] [CL-SUI-14] derives in a regular run $what',
      async ({ birthday, previousRunAt, day }) => {
        const planOf = await plan(regular(previousRunAt, nextGame), birthday);

        expect(planOf).toMatchObject({ creations: [{ gameDayOn: day }], drops: [] });
      },
    );

    it('[CL-TAX-19] derives no game started before his previous run, nor one that has its event', async () => {
      await expect(plan(regular(NOW - DAY_MS, null))).resolves.toMatchObject({ creations: [] });
      await derive(player.id, 'birthday', birthdayGame);

      await expect(plan(full)).resolves.toStrictEqual({
        kind: 'ready',
        creations: [],
        drops: [],
        restamps: [],
      });
    });

    it('[STA-48] [CL-STA-28] [CL-STA-24] waits while the spans cannot tell the season of a game on his birthday, and derives none in a season not covered', async () => {
      const { type, frame } = await typeAndFrame(null, NOW);
      const query = { player: await planned(player, HIS_BIRTHDAY), type, run: full };

      await expect(
        planType(db, { ...query, frame: { seasons: [], coveredSeasons: ['2026-27'] } }),
      ).resolves.toStrictEqual({ kind: 'wait' });
      await expect(
        planType(db, { ...query, frame: { ...frame, coveredSeasons: [] } }),
      ).resolves.toMatchObject({ kind: 'ready', creations: [] });
    });

    it.each([
      ['canceled', { status: 'canceled' }, 'game_canceled'],
      [
        'canceled and moved to the next day',
        { status: 'canceled', gameDayOn: '2026-10-27' },
        'game_canceled',
      ],
      ['postponed', { status: 'postponed' }, 'date_changed'],
      ['moved to the next day', { gameDayOn: '2026-10-27' }, 'date_changed'],
    ] as const)(
      '[CL-TAX-19] [CL-SUI-14] drops the event of a game %s with its reason, and with a changed mapping whenever the request holds that cause',
      async (_, change, reason) => {
        const eventId = await derive(player.id, 'birthday', birthdayGame);
        await db.update(games).set(change).where(eq(games.id, birthdayGame));

        await expect(plan(full)).resolves.toMatchObject({
          drops: [{ eventId, caseId: null, reason, hasStarted: true }],
        });
        await expect(plan({ ...full, hasMappingChanged: true })).resolves.toMatchObject({
          drops: [{ eventId, reason: 'mapping_changed' }],
        });
      },
    );

    it('[CL-TAX-19] drops the event of a game that his team no longer plays as his leaving the team, and with a changed mapping whenever the request holds that cause', async () => {
      const eventId = await derive(player.id, 'birthday', birthdayGame);
      const teams = { homeTeamId: await teamOf('5'), awayTeamId: await teamOf('6') };
      await db.update(games).set(teams).where(eq(games.id, birthdayGame));

      await expect(plan(full)).resolves.toMatchObject({
        drops: [{ eventId, reason: 'player_left_team' }],
      });
      await expect(plan({ ...full, hasMappingChanged: true })).resolves.toMatchObject({
        drops: [{ eventId, reason: 'mapping_changed' }],
      });
    });

    it('[CL-TAX-19] [CL-TEL-21] drops for a corrected birthday as such, and as a changed mapping whenever the request holds that cause', async () => {
      const eventId = await derive(player.id, 'birthday', birthdayGame);
      const drop = { eventId, caseId: null, hasStarted: true };

      await expect(plan(full, ON_NEXT_GAME_DAY)).resolves.toMatchObject({
        drops: [{ ...drop, reason: 'birthday_corrected' }],
      });
      const afterRemap = { ...full, hasMappingChanged: true };
      await expect(plan(afterRemap, ON_NEXT_GAME_DAY)).resolves.toMatchObject({
        drops: [{ ...drop, reason: 'mapping_changed' }],
      });
    });

    it('[CL-TAX-19] [CL-SEN-25] drops by a regular run only the event of a game to come, and by a full run that of a started game too', async () => {
      const started = await derive(player.id, 'birthday', birthdayGame);
      const upcoming = await derive(player.id, 'birthday', nextGame);

      await expect(plan(regular(NOW, nextGame), NO_GAME_DAY)).resolves.toMatchObject({
        drops: [{ eventId: upcoming, hasStarted: false }],
      });
      await expect(plan(full, NO_GAME_DAY)).resolves.toMatchObject({
        drops: [
          { eventId: started, hasStarted: true },
          { eventId: upcoming, hasStarted: false },
        ],
      });
    });

    it('[CL-TAX-19] [CL-SEN-25] counts a game as started from its scheduled tip-off: a full run drops its event as started, and a regular run keeps it', async () => {
      const eventId = await derive(player.id, 'birthday', nextGame);
      const [game] = await db.select().from(games).where(eq(games.id, nextGame));
      assert.ok(game);
      const tipOff = game.scheduledStartAt.getTime();

      await expect(plan(runAt(tipOff, 'full'), NO_GAME_DAY)).resolves.toMatchObject({
        drops: [{ eventId, hasStarted: true }],
      });
      await expect(plan(runAt(tipOff - 1, 'full'), NO_GAME_DAY)).resolves.toMatchObject({
        drops: [{ eventId, hasStarted: false }],
      });
      await expect(plan(runAt(tipOff, 'regular'), NO_GAME_DAY)).resolves.toMatchObject({
        drops: [],
      });
      await expect(plan(runAt(tipOff - 1, 'regular'), NO_GAME_DAY)).resolves.toMatchObject({
        drops: [{ eventId, hasStarted: false }],
      });
    });

    it('[CL-TAX-22] gives by a full run the version in force to the events it keeps, and none by a regular run', async () => {
      const kept = await derive(player.id, 'birthday', birthdayGame);
      await derive(player.id, 'birthday', nextGame);
      const { type, frame } = await typeAndFrame(null, NOW);
      const query = {
        player: await planned(player, HIS_BIRTHDAY),
        type: { ...type, versionNumber: 2 },
        frame,
      };

      await expect(planType(db, { ...query, run: full })).resolves.toMatchObject({
        restamps: [kept],
      });
      await expect(planType(db, { ...query, run: regular(NOW, null) })).resolves.toMatchObject({
        restamps: [],
      });
    });
  });

  describe('of his first games against a former team', () => {
    let player: Followed;
    const full: PlanRun = { kind: 'full', at: AFTER_2025_26, hasMappingChanged: false };

    beforeEach(async () => {
      installFakeClock(fixedClock(AFTER_2025_26));
      await insertEventType(db, {
        id: FORMER_TEAM,
        name: 'Return to a former team',
        datingRule: 'The first game against a former team.',
        knownInAdvance: true,
        calendarDerivation: 'former_team',
      });
      await insertLeagueSeason(db, '2025-26');
      player = await follow('p02', '2025-26');
    }, DATABASE_TEST_TIMEOUT_MS);

    /** The plan of the former-team type for him, by a full run, his inputs `inputs` if given. */
    async function plan(inputs?: CalendarInputs) {
      const { type, frame } = await typeAndFrame(FORMER_TEAM, AFTER_2025_26);
      const of = await planned(player, player.birthday, inputs);
      return planType(db, { player: of, type, run: full, frame });
    }

    it('[CL-TAX-18] [CL-JOU-18] [CL-DSN-20] derives his first game against the team he left, named as it was that season', async () => {
      await expect(plan()).resolves.toMatchObject({
        kind: 'ready',
        creations: [
          {
            description: {
              template: 'former_team',
              player: player.displayName,
              team: 'Pine Valley Lynx',
            },
          },
        ],
        drops: [],
      });
    });

    it('[CL-TAX-19] waits while the season of the reunion lists no name for the former team', async () => {
      const lynx = await teamOf('2');
      await db
        .delete(teamSeasons)
        .where(and(eq(teamSeasons.teamId, lynx), eq(teamSeasons.season, '2025-26')));

      await expect(plan()).resolves.toStrictEqual({ kind: 'wait' });
    });

    it('[CL-TAX-19] drops for another opponent once the schedule changed after the event, and for a corrected team history otherwise', async () => {
      const first = await plan();
      assert.ok(first.kind === 'ready');
      const [reunion] = first.creations;
      assert.ok(reunion);
      const eventId = await derive(player.id, FORMER_TEAM, reunion.gameId);
      const lynx = await teamOf('2');
      const inputs = await calendarInputs(db, player.id);
      const corrected = {
        ...inputs,
        stints: inputs.stints.filter(({ teamId }) => teamId !== lynx),
        lines: inputs.lines.filter(({ teamId }) => teamId !== lynx),
      };

      await expect(plan(corrected)).resolves.toMatchObject({
        drops: [{ eventId, reason: 'team_history_corrected' }],
      });
      // A schedule changed at the very instant the event was derived, not after it.
      const [event] = await db.select().from(events).where(eq(events.id, eventId));
      assert.ok(event);
      await db
        .update(games)
        .set({ scheduleChangedAt: event.createdAt })
        .where(eq(games.id, reunion.gameId));
      await expect(plan(corrected)).resolves.toMatchObject({
        drops: [{ eventId, reason: 'team_history_corrected' }],
      });
      const [game] = await db.select().from(games).where(eq(games.id, reunion.gameId));
      assert.ok(game);
      const otters = await teamOf('4');
      const opponent = game.homeTeamId === lynx ? { homeTeamId: otters } : { awayTeamId: otters };
      const changedAt = new Date(AFTER_2025_26 + DAY_MS);
      await db
        .update(games)
        .set({ ...opponent, scheduleChangedAt: changedAt })
        .where(eq(games.id, reunion.gameId));
      await expect(plan()).resolves.toMatchObject({
        drops: [{ eventId, reason: 'opponent_changed' }],
      });
    });
  });
});
