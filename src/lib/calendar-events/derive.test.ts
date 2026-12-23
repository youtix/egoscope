import assert from 'node:assert/strict';

import { and, asc, eq, gt, inArray, or } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  calendarDerivationRequests,
  createTestDatabase,
  events,
  eventTypes,
  followedPlayers,
  games,
  journalEntries,
  parameterOverrides,
  recalculationJobs,
  signalRollbacksAsAnotherCopy,
  statsSourceMappings,
  teamSourceRefs,
} from '@/lib/db';
import { createCalendarDerived } from '@/lib/events';
import { logger } from '@/lib/log';
import { err, ok } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertCalendarType,
  insertCollectionRun,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { processDerivations } from './derive';

import type { DerivationContext } from './derive';
import type { DerivationReactions, NewCalendarDerivationRequestRow } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { FixedClock } from '@/lib/time';

// What the statistics source and the schedule give, which a test takes away, and what a
// test does in a player's transaction once his inputs are read.
const reads = vi.hoisted(() => {
  const state: {
    isConfigured: boolean;
    isNextGameRead: boolean;
    areMappingsReversed: boolean;
    afterInputs: ((tx: Database | Transaction) => unknown) | null;
  } = { isConfigured: true, isNextGameRead: true, areMappingsReversed: false, afterInputs: null };
  return state;
});

vi.mock(import('@/lib/games'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    firstCoveredSeason: () =>
      reads.isConfigured ? original.firstCoveredSeason() : err({ kind: 'not_configured' } as const),
    nextGame: async (db, playerId, at) =>
      reads.isNextGameRead
        ? original.nextGame(db, playerId, at)
        : err({ kind: 'player_not_found' } as const),
    establishedMappings: async (db) => {
      const mappings = await original.establishedMappings(db);
      return reads.areMappingsReversed ? new Map([...mappings].toReversed()) : mappings;
    },
    calendarInputs: async (db, playerId) => {
      const inputs = await original.calendarInputs(db, playerId);
      await reads.afterInputs?.(db);
      return inputs;
    },
  };
});

// 9 November 2026, noon UTC: the league's 2026-27 has played its games before the 8th.
const NOW = toEpochMs(Date.UTC(2026, 10, 9, 12));
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const LEASE_MS = 300_000;
const DEADLINE = toEpochMs(NOW + MINUTE_MS);
const FORMER_TEAM = 'former-team';
const FIRST = leaguePlayerId('p01');
const OTHER = leaguePlayerId('p09');
// The run derives the players in the ascending order of their ids.
const [LOWER, HIGHER] = FIRST < OTHER ? [FIRST, OTHER] : [OTHER, FIRST];

/** The team that the source names for each of the two. */
const teamRefOf = (playerId: string) => (playerId === FIRST ? '1' : '3');
// His team's next game, and the birthday game of the first invented player.
const NEXT_GAME_DAY = '2026-11-10';
const BIRTHDAY_GAME_DAY = '2026-10-26';
// A cap that a birthday text fits under and a former-team text does not.
const SHORTEST_CAP = 80;

/** Reactions that do nothing. */
const none = () => vi.fn<DerivationReactions>().mockResolvedValue(ok(undefined));

describe(
  'the run of the calendar derivation requests',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;
    let clock: FixedClock;
    let ctx: DerivationContext;

    /** The team that the source names `ref`. */
    async function teamOf(ref: string): Promise<number> {
      const [row] = await db
        .select({ id: teamSourceRefs.teamId })
        .from(teamSourceRefs)
        .where(eq(teamSourceRefs.sourceTeamRef, ref));
      assert.ok(row, `team ${ref}`);
      return row.id;
    }

    /** The game of the team that the source names `ref` on `day`, or its first after now on `next`. */
    async function gameOn(day: string, ref: string): Promise<number> {
      const team = await teamOf(ref);
      const ofTeam = or(eq(games.homeTeamId, team), eq(games.awayTeamId, team));
      const when =
        day === 'next' ? gt(games.scheduledStartAt, new Date(NOW)) : eq(games.gameDayOn, day);
      const [row] = await db
        .select({ id: games.id })
        .from(games)
        .where(and(when, ofTeam))
        .orderBy(asc(games.scheduledStartAt))
        .limit(1);
      assert.ok(row, `the game of team ${ref} on ${day}`);
      return row.id;
    }

    /** Records a request, pending unless `fields` gives it a lease. */
    async function request(fields: Partial<NewCalendarDerivationRequestRow>) {
      const [row] = await db
        .insert(calendarDerivationRequests)
        .values({
          kind: 'full',
          cause: 'type_validated',
          followsOwnerChange: false,
          requestedAt: new Date(NOW),
          ...fields,
        })
        .returning();
      assert.ok(row);
      return row;
    }

    /** The event that a derivation of `eventTypeId` created for `playerId` and `gameId`. */
    async function derived(playerId: string, eventTypeId: string, gameId: number) {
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

    /** Sets the birthday of `playerId`. */
    async function bornOn(playerId: string, month: number, day: number) {
      await db
        .update(followedPlayers)
        .set({ birthdayMonth: month, birthdayDay: day })
        .where(eq(followedPlayers.id, playerId));
    }

    /** His calendar events, as type and game, in ascending id. */
    async function eventsOf(playerId: string) {
      return db
        .select({ id: events.id, type: events.eventTypeId, gameId: events.derivedGameId })
        .from(events)
        .where(eq(events.playerId, playerId))
        .orderBy(asc(events.id));
    }

    /** The instant of his last regular run, or null. */
    async function lastRunOf(playerId: string) {
      const [row] = await db
        .select({ at: followedPlayers.lastCalendarDerivationAt })
        .from(followedPlayers)
        .where(eq(followedPlayers.id, playerId));
      return row?.at ?? null;
    }

    const requests = async () => db.select().from(calendarDerivationRequests);

    const calendarJournal = async () =>
      db
        .select({ messageKey: journalEntries.messageKey, taskRunId: journalEntries.taskRunId })
        .from(journalEntries)
        .where(
          inArray(journalEntries.messageKey, ['calendar_event_derived', 'calendar_event_dropped']),
        );

    /** Reactions that take two minutes each, the event they receive still there. */
    function slowReactions() {
      return vi.fn<DerivationReactions>(async (tx, drop) => {
        const before = await tx
          .select({ id: events.id })
          .from(events)
          .where(eq(events.id, drop.eventId));
        assert.equal(before.length, 1);
        clock.advance(2 * MINUTE_MS);
        return ok(undefined);
      });
    }

    beforeEach(async () => {
      reads.isConfigured = true;
      reads.isNextGameRead = true;
      reads.areMappingsReversed = false;
      reads.afterInputs = null;
      clock = fixedClock(NOW);
      const restoreClock = installFakeClock(clock);
      const database = await createTestDatabase();
      db = database.db;
      await insertCalendarType(db);
      await insertEventType(db, {
        id: FORMER_TEAM,
        name: 'Return to a former team',
        datingRule: 'The first game against a former team.',
        knownInAdvance: true,
        calendarDerivation: 'former_team',
      });
      await insertLeagueSeason(db, '2026-27');
      const herons = await teamOf('1');
      for (const [source, team] of [
        ['p01', herons],
        ['p09', await teamOf('3')],
      ] as const) {
        const player = await insertPlayer(db, { source, overrides: { currentTeamId: team } });
        await insertBoxScores(db, { playerId: player.id, source, season: '2026-27' });
      }
      const run = await insertCollectionRun(db, { overrides: { taskKey: 'calendar-derivation' } });
      ctx = { db, deadline: DEADLINE, taskRunId: run.id };
      return async () => {
        restoreClock();
        await database.close();
      };
    }, DATABASE_TEST_TIMEOUT_MS);

    it('[CL-TAX-19] [TRV-30] answers done when no request is due, leaving alone one that a live run holds', async () => {
      const held = await request({ leaseExpiresAt: new Date(NOW + MINUTE_MS) });

      await expect(processDerivations(ctx, none())).resolves.toStrictEqual(
        ok({ kind: 'done', waits: 0, refusedTexts: 0 }),
      );
      await expect(requests()).resolves.toStrictEqual([held]);
    });

    it('[CL-TAX-19] [CL-SUI-14] runs a full request for every player: his started games derived and journaled, one job, the request deleted, no run instant noted', async () => {
      await request({ cause: 'type_validated' });

      await expect(processDerivations(ctx, none())).resolves.toStrictEqual(
        ok({ kind: 'done', waits: 0, refusedTexts: 0 }),
      );

      const birthdayGame = await gameOn(BIRTHDAY_GAME_DAY, '1');
      const found = {
        first: await eventsOf(FIRST),
        other: await eventsOf(OTHER),
        journal: await calendarJournal(),
        jobs: await db.select({ cause: recalculationJobs.cause }).from(recalculationJobs),
        requests: await requests(),
        lastRun: await lastRunOf(FIRST),
      };
      expect(found).toMatchObject({
        first: [{ type: 'birthday', gameId: birthdayGame }],
        other: [],
        journal: [{ messageKey: 'calendar_event_derived', taskRunId: ctx.taskRunId }],
        jobs: [{ cause: 'taxonomy_changed' }],
        requests: [],
        lastRun: null,
      });
    });

    it('[CL-TAX-19] [CL-JOU-05] [CL-SUI-14] derives by a regular run his next game when it qualifies, no game started before his previous run, and notes the run’s instant', async () => {
      await db
        .update(followedPlayers)
        .set({ lastCalendarDerivationAt: new Date(NOW - DAY_MS) })
        .where(eq(followedPlayers.id, FIRST));
      await request({ kind: 'regular', cause: 'statistics_update', playerId: FIRST });
      await processDerivations(ctx, none());
      // His birthday game of 26 October started before his previous run.
      await expect(eventsOf(FIRST)).resolves.toStrictEqual([]);
      await bornOn(FIRST, 11, 10);
      await request({ kind: 'regular', cause: 'statistics_update', playerId: FIRST });

      await processDerivations(ctx, none());

      const nextGame = await gameOn(NEXT_GAME_DAY, '1');
      await expect(eventsOf(FIRST)).resolves.toMatchObject([
        { type: 'birthday', gameId: nextGame },
      ]);
      await expect(lastRunOf(FIRST)).resolves.toStrictEqual(new Date(NOW));
      await expect(lastRunOf(OTHER)).resolves.toBeNull();
    });

    it('[CL-JOU-05] notes no run instant for a regular request of one type, which covers only part of his run', async () => {
      await request({
        kind: 'regular',
        cause: 'statistics_update',
        playerId: FIRST,
        eventTypeId: 'birthday',
      });

      await expect(processDerivations(ctx, none())).resolves.toStrictEqual(
        ok({ kind: 'done', waits: 0, refusedTexts: 0 }),
      );
      await expect(lastRunOf(FIRST)).resolves.toBeNull();
    });

    it('[CL-TAX-19] derives by a request of one type that type alone, leaving alone the other type’s event that no longer qualifies, and logs nothing', async () => {
      const warn = vi.spyOn(logger, 'warn');
      const birthdayGame = await gameOn(BIRTHDAY_GAME_DAY, '1');
      const stale = await derived(FIRST, FORMER_TEAM, birthdayGame);
      await request({ cause: 'type_validated', eventTypeId: 'birthday' });
      const reactions = none();

      await processDerivations(ctx, reactions);

      await expect(eventsOf(FIRST)).resolves.toMatchObject([{ id: stale }, { type: 'birthday' }]);
      expect([reactions.mock.calls, warn.mock.calls]).toStrictEqual([[], []]);
      warn.mockRestore();
    });

    it('[CL-TAX-19] [CL-JOU-05] derives nothing for a withdrawn player, whose run is not noted, and still deletes the request', async () => {
      await db
        .update(followedPlayers)
        .set({ status: 'withdrawn' })
        .where(eq(followedPlayers.id, FIRST));
      await request({ kind: 'regular', cause: 'collection_pass' });

      await processDerivations(ctx, none());

      await expect(eventsOf(FIRST)).resolves.toStrictEqual([]);
      await expect(lastRunOf(FIRST)).resolves.toBeNull();
      await expect(lastRunOf(OTHER)).resolves.toStrictEqual(new Date(NOW));
      await expect(requests()).resolves.toStrictEqual([]);
    });

    it('[CL-TAX-19] [CL-JOU-05] lets every type wait while his next game cannot be read, notes no run and deletes the request', async () => {
      reads.isNextGameRead = false;
      await bornOn(FIRST, 11, 10);
      await request({ kind: 'regular', cause: 'statistics_update', playerId: FIRST });

      await expect(processDerivations(ctx, none())).resolves.toStrictEqual(
        ok({ kind: 'done', waits: 2, refusedTexts: 0 }),
      );
      const found = {
        events: await eventsOf(FIRST),
        lastRun: await lastRunOf(FIRST),
        requests: await requests(),
      };
      expect(found).toStrictEqual({ events: [], lastRun: null, requests: [] });
    });

    it('[CL-STA-22] [CL-TAX-19] lets every type of every player wait while the statistics source is not configured, and deletes the request', async () => {
      reads.isConfigured = false;
      await request({ cause: 'type_validated' });

      await expect(processDerivations(ctx, none())).resolves.toStrictEqual(
        ok({ kind: 'done', waits: 4, refusedTexts: 0 }),
      );
      const found = {
        first: await eventsOf(FIRST),
        other: await eventsOf(OTHER),
        requests: await requests(),
      };
      expect(found).toStrictEqual({ first: [], other: [], requests: [] });
    });

    it('[CL-TAX-19] [TRV-30] answers more when its deadline comes between two requests, leaving the next one untouched, and done when it comes after the last', async () => {
      await derived(FIRST, 'birthday', await gameOn(BIRTHDAY_GAME_DAY, '1'));
      await derived(OTHER, 'birthday', await gameOn(BIRTHDAY_GAME_DAY, '3'));
      await bornOn(FIRST, 1, 1);
      const earliest = await request({ cause: 'birthday_changed', playerId: FIRST });
      const next = await request({ cause: 'birthday_changed', playerId: OTHER });
      // A new version of the earliest row, which a read in storage order meets last.
      await db
        .update(calendarDerivationRequests)
        .set({ requestedAt: new Date(NOW) })
        .where(eq(calendarDerivationRequests.id, earliest.id));
      const reactions = slowReactions();

      await expect(processDerivations(ctx, reactions)).resolves.toStrictEqual(
        ok({ kind: 'more', waits: 0, refusedTexts: 0 }),
      );
      await expect(requests()).resolves.toStrictEqual([next]);

      const later = { ...ctx, deadline: toEpochMs(NOW + 3 * MINUTE_MS) };
      await expect(processDerivations(later, reactions)).resolves.toStrictEqual(
        ok({ kind: 'done', waits: 0, refusedTexts: 0 }),
      );
      await expect(requests()).resolves.toStrictEqual([]);
    });

    it('[CL-TAX-19] [TRV-30] stops at the deadline with the request leased and its cursor, and a later run resumes after its lease with the next player', async () => {
      // The run derives the players in the ascending order of their ids.
      const [first, second] = FIRST < OTHER ? [FIRST, OTHER] : [OTHER, FIRST];
      // His birthday no longer on the game of each event, so that the run drops both.
      const eventOf = new Map([
        [FIRST, await derived(FIRST, 'birthday', await gameOn(BIRTHDAY_GAME_DAY, '1'))],
        [OTHER, await derived(OTHER, 'birthday', await gameOn(BIRTHDAY_GAME_DAY, '3'))],
      ]);
      await bornOn(FIRST, 1, 1);
      const { id } = await request({ cause: 'birthday_changed' });
      // Each drop takes two minutes, past the deadline of the run.
      const reactions = slowReactions();

      await expect(processDerivations(ctx, reactions)).resolves.toStrictEqual(
        ok({ kind: 'more', waits: 0, refusedTexts: 0 }),
      );
      await expect(requests()).resolves.toMatchObject([
        { id, leaseExpiresAt: new Date(NOW + LEASE_MS), progressCursor: first },
      ]);
      const dropped = () => reactions.mock.calls.map(([, drop]) => drop.eventId);
      expect(dropped()).toStrictEqual([eventOf.get(first)]);

      clock.advance(LEASE_MS);
      const later = { ...ctx, deadline: toEpochMs(NOW + 2 * LEASE_MS) };
      await expect(processDerivations(later, reactions)).resolves.toStrictEqual(
        ok({ kind: 'done', waits: 0, refusedTexts: 0 }),
      );
      expect(dropped()).toStrictEqual([eventOf.get(first), eventOf.get(second)]);
      await expect(requests()).resolves.toStrictEqual([]);
    });

    it('[CL-TAX-19] [TRV-30] stops at the end of its lease before the deadline, and a run at its lapse resumes after the cursor with the next player', async () => {
      // The mappings come in descending id, which the run puts back in ascending order.
      reads.areMappingsReversed = true;
      // Each player takes the whole lease.
      reads.afterInputs = () => {
        clock.advance(LEASE_MS);
      };
      await request({ kind: 'regular', cause: 'statistics_update' });
      const far = { ...ctx, deadline: toEpochMs(NOW + 10 * LEASE_MS) };

      await expect(processDerivations(far, none())).resolves.toStrictEqual(
        ok({ kind: 'more', waits: 0, refusedTexts: 0 }),
      );
      await expect(requests()).resolves.toMatchObject([
        { leaseExpiresAt: new Date(NOW + LEASE_MS), progressCursor: LOWER },
      ]);
      await expect(processDerivations(far, none())).resolves.toStrictEqual(
        ok({ kind: 'done', waits: 0, refusedTexts: 0 }),
      );
      const found = [await lastRunOf(LOWER), await lastRunOf(HIGHER), await requests()];
      expect(found).toStrictEqual([new Date(NOW), new Date(NOW + LEASE_MS), []]);
    });

    it('[CL-TAX-20] creates and drops nothing more of a type withdrawn while the run goes from one player to the next', async () => {
      await bornOn(LOWER, 10, 26);
      await bornOn(HIGHER, 10, 26);
      const stale = await derived(HIGHER, 'birthday', await gameOn('next', teamRefOf(HIGHER)));
      // The owner withdraws the type once the first player's run has read it.
      reads.afterInputs = async (tx) => {
        reads.afterInputs = null;
        await tx
          .update(eventTypes)
          .set({
            status: 'withdrawn',
            withdrawalReasonKind: 'entered',
            withdrawalReason: 'Dropped.',
          })
          .where(eq(eventTypes.id, 'birthday'));
      };
      await request({ cause: 'type_changed', eventTypeId: 'birthday' });

      await processDerivations(ctx, none());

      const birthdayGame = await gameOn(BIRTHDAY_GAME_DAY, teamRefOf(LOWER));
      await expect(eventsOf(LOWER)).resolves.toMatchObject([
        { type: 'birthday', gameId: birthdayGame },
      ]);
      await expect(eventsOf(HIGHER)).resolves.toMatchObject([{ id: stale }]);
    });

    it('[CL-TAX-18] [CL-TAX-19] derives nothing for a followed player without an established statistics mapping', async () => {
      await db.delete(statsSourceMappings).where(eq(statsSourceMappings.playerId, FIRST));
      await request({ cause: 'type_validated' });

      await processDerivations(ctx, none());

      await expect(eventsOf(FIRST)).resolves.toStrictEqual([]);
    });

    it('[CL-TAX-19] [CL-TEL-21] gives the reactions’ error, the player’s transaction rolled back and the request left leased', async () => {
      await derived(FIRST, 'birthday', await gameOn(BIRTHDAY_GAME_DAY, '1'));
      await bornOn(FIRST, 1, 1);
      await request({ cause: 'birthday_changed', playerId: FIRST, followsOwnerChange: true });
      signalRollbacksAsAnotherCopy(db);
      const reactions = vi.fn<DerivationReactions<'refused'>>().mockResolvedValue(err('refused'));

      await expect(processDerivations(ctx, reactions)).resolves.toStrictEqual(err('refused'));

      expect(reactions.mock.calls.map(([, drop]) => drop)).toMatchObject([
        { reason: 'birthday_corrected', followsOwnerChange: true },
      ]);
      await expect(eventsOf(FIRST)).resolves.toHaveLength(1);
      await expect(calendarJournal()).resolves.toStrictEqual([]);
      await expect(requests()).resolves.toMatchObject([
        { leaseExpiresAt: new Date(NOW + LEASE_MS), progressCursor: null },
      ]);
    });

    it('[CL-TAX-19] [CL-TEL-21] gives each drop of a request whose cause is a changed mapping that reason, before his corrected birthday', async () => {
      await derived(FIRST, 'birthday', await gameOn(BIRTHDAY_GAME_DAY, '1'));
      await bornOn(FIRST, 1, 1);
      await request({ cause: 'mapping_changed', playerId: FIRST });
      const reactions = none();

      await processDerivations(ctx, reactions);

      expect(reactions.mock.calls).toMatchObject([[{}, { reason: 'mapping_changed' }]]);
      await expect(eventsOf(FIRST)).resolves.toStrictEqual([]);
    });

    it('[STA-48] [CL-TAX-19] lets a type wait while the spans cannot tell the season of a game it needs, the other type going on, no run instant noted, the request deleted', async () => {
      const [next] = await db
        .select()
        .from(games)
        .where(eq(games.id, await gameOn(NEXT_GAME_DAY, '1')));
      assert.ok(next);
      // A game of his team on a day that no stored span holds: 15 February 2028.
      await db.insert(games).values({
        statsSource: next.statsSource,
        sourceGameRef: 'stray',
        season: next.season,
        phase: next.phase,
        status: 'scheduled',
        scheduledStartAt: new Date(Date.UTC(2028, 1, 16, 0, 30)),
        isStartTimeTbd: false,
        gameDayOn: '2028-02-15',
        homeTeamId: next.homeTeamId,
        awayTeamId: next.awayTeamId,
        overtimeCount: 0,
        homeLinesPublished: false,
        awayLinesPublished: false,
        lastFetchedAt: next.lastFetchedAt,
        scheduleChangedAt: next.scheduleChangedAt,
      });
      await bornOn(FIRST, 2, 15);
      const kept = await derived(FIRST, 'birthday', next.id);
      await derived(FIRST, FORMER_TEAM, next.id);
      await request({ kind: 'regular', cause: 'statistics_update', playerId: FIRST });

      await expect(processDerivations(ctx, none())).resolves.toStrictEqual(
        ok({ kind: 'done', waits: 1, refusedTexts: 0 }),
      );
      await expect(eventsOf(FIRST)).resolves.toMatchObject([{ id: kept, type: 'birthday' }]);
      await expect(lastRunOf(FIRST)).resolves.toBeNull();
      await expect(requests()).resolves.toStrictEqual([]);
    });

    it('[DSN-20] [CL-TAX-19] skips a game whose text is refused, derives the rest, notes no run, deletes the request, and logs the refusal once without its text', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      await insertLeagueSeason(db, '2025-26');
      const traded = await insertPlayer(db, { source: 'p02' });
      await insertBoxScores(db, { playerId: traded.id, source: 'p02', season: '2025-26' });
      // His team's game of 8 November 2025, after his trade to the Comets, on no day of 2026-27.
      await bornOn(traded.id, 11, 8);
      await db
        .insert(parameterOverrides)
        .values({ parameterKey: 'events.maxDescriptionLength', value: SHORTEST_CAP });
      await request({ kind: 'regular', cause: 'statistics_update', playerId: traded.id });

      await expect(processDerivations(ctx, none())).resolves.toStrictEqual(
        ok({ kind: 'done', waits: 1, refusedTexts: 1 }),
      );

      const birthdayGame = await gameOn('2025-11-08', '3');
      await expect(eventsOf(traded.id)).resolves.toMatchObject([
        { type: 'birthday', gameId: birthdayGame },
      ]);
      await expect(lastRunOf(traded.id)).resolves.toBeNull();
      await expect(requests()).resolves.toStrictEqual([]);
      expect(warn.mock.calls).toStrictEqual([
        [
          'The calendar derivation could not write the description of some events.',
          { refusals: [{ playerId: traded.id, eventTypeId: FORMER_TEAM, codes: ['too_long'] }] },
        ],
      ]);
      warn.mockRestore();
    });
  },
);
