import { asc, eq, ne } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase, games, regroupingExits, trackedCaseDecisions } from '@/lib/db';
import { ok } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAwaitingCase,
  insertDetectedEvent,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  insertRegroupingExit,
  insertTrackedCase,
  insertTrackedDecision,
  leaguePlayerId,
  MEDIA_STORM,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { moveEventReferences } from './merge-references';
import { moveCaseReferences } from './references';
import { required } from './stored-values';

import type { cases, Database } from '@/lib/db';
import type { FixedClock } from '@/lib/time';

const P01 = leaguePlayerId('p01');
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
// His game of 10 November, at 19:30 in New York, his cases, detected two days before, and the
// merge, two hours after the start.
const TIP_OFF = toEpochMs(Date.UTC(2026, 10, 11, 0, 30));
const CREATED = toEpochMs(TIP_OFF - 2 * DAY_MS);
const AFTER = toEpochMs(TIP_OFF + 2 * HOUR_MS);
const MISSING = 999_999;
// What file 08 writes once his game is measured: a valid case, its gap 0.5 (SEN-07).
const MEASURED = {
  status: 'measured',
  statusReason: null,
  performanceIndex: 14.2,
  baselineSeason: '2026-27',
  baselinePhase: 'regular_season',
  baselineGameCount: 12,
  baselineMean: 12.5,
  baselineStandardDeviation: 3.4,
  baselineStatus: 'provisional',
  baselineIsPartial: true,
  normalizedGap: 0.5,
  gapStatus: 'provisional',
} as const satisfies Partial<typeof cases.$inferInsert>;
// His forecast of a decrease, frozen at the start of his game.
const FROZEN_DECREASE = {
  forecastState: 'frozen',
  forecastSource: 'player_profile',
  forecastLevel: 'probable',
  forecastDirection: 'decrease',
  announcedMeanGap: -0.4,
  forecastCaseCount: 12,
  forecastProfileConfidence: 'high',
  forecastFrozenAt: new Date(TIP_OFF),
} as const;
// A decision that moved the measured game, recorded with the start of the game it replaced.
const GAME_CHANGE = {
  kind: 'reference_date_corrected',
  effect: 'measured_game_change',
  replacedGameStartAt: new Date(TIP_OFF),
} as const;
// The dismissal of an event, which takes its case out of the counts.
const DISMISSAL = { kind: 'event_dismissed', effect: 'exit' } as const;
// The values of the exit of his absorbed case: its forecast of a decrease, the opposite gap.
const EXIT_VALUES = {
  playerId: P01,
  eventTypeId: MEDIA_STORM,
  overallSubrow: 'probable_profile',
  gapInForecastDirection: -0.5,
};

describe(
  'the merge of two detected events in tracking',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;
    let clock: FixedClock;
    let gameId: number;

    /**
     * A media storm case of his, created two days before his game, measured at `measuredGameId`
     * or awaiting his next game without one, with its tracked case unless `isTracked` is false
     * and its forecast of a decrease frozen when measured.
     */
    const caseOf = async (measuredGameId: number | null, isTracked = true) => {
      const state = measuredGameId === null ? {} : { ...MEASURED, measuredGameId };
      const overrides = { createdAt: new Date(CREATED), ...state };
      const { id: caseId } = await insertAwaitingCase(db, { playerId: P01, overrides });
      const forecast = measuredGameId === null ? {} : FROZEN_DECREASE;
      const tracked = isTracked
        ? await insertTrackedCase(db, { caseId, overrides: forecast })
        : null;
      return { caseId, trackedCaseId: tracked?.id ?? 0 };
    };
    /** A detected storm of his, in the case `caseId`, or in none. */
    const detectedIn = async (caseId: number | null) => {
      const event = await insertDetectedEvent(db, { playerId: P01, overrides: { caseId } });
      return event.id;
    };
    /** A decision on the tracked case, as `decisions` reads it. */
    const decided = async (trackedCaseId: number, overrides = {}) => {
      const { id, playerEventId, replacedGameStartAt } = await insertTrackedDecision(db, {
        trackedCaseId,
        overrides,
      });
      return { id, trackedCaseId, playerEventId, replacedGameStartAt };
    };
    /** The merge run at `at`, in a transaction of its own. */
    const mergeAt = async (at: number, fromEventId: number, intoEventId: number) => {
      clock.advance(at - clock.now());
      return db.transaction(async (tx) => moveEventReferences(tx, fromEventId, intoEventId));
    };
    const exits = async () =>
      db
        .select({
          playerEventId: regroupingExits.playerEventId,
          playerId: regroupingExits.playerId,
          eventTypeId: regroupingExits.eventTypeId,
          overallSubrow: regroupingExits.overallSubrow,
          gapInForecastDirection: regroupingExits.gapInForecastDirection,
        })
        .from(regroupingExits)
        .orderBy(asc(regroupingExits.id));
    const decisions = async () =>
      db
        .select({
          id: trackedCaseDecisions.id,
          trackedCaseId: trackedCaseDecisions.trackedCaseId,
          playerEventId: trackedCaseDecisions.playerEventId,
          replacedGameStartAt: trackedCaseDecisions.replacedGameStartAt,
        })
        .from(trackedCaseDecisions)
        .orderBy(asc(trackedCaseDecisions.id));
    /**
     * His absorbed case, measured at his game, which holds the absorbed event alone, with a
     * dismissal of that event and the case excluded; the kept event, in a tracked case of its own;
     * and a third tracked case, with a dismissal of the absorbed event and an exit tied to it.
     */
    const merging = async () => {
      const absorbed = await caseOf(gameId);
      const kept = await caseOf(null);
      const third = await caseOf(null);
      const from = await detectedIn(absorbed.caseId);
      const into = await detectedIn(kept.caseId);
      const elsewhere = await decided(third.trackedCaseId, { ...DISMISSAL, playerEventId: from });
      const dismissal = await decided(absorbed.trackedCaseId, {
        ...DISMISSAL,
        playerEventId: from,
      });
      const exclusion = await decided(absorbed.trackedCaseId);
      const exitOverrides = {
        overallSubrow: 'general_trend',
        gapInForecastDirection: 1.2,
      } as const;
      await insertRegroupingExit(db, {
        playerEventId: from,
        playerId: P01,
        eventTypeId: MEDIA_STORM,
        overrides: exitOverrides,
      });
      const earlierExit = { ...exitOverrides, playerId: P01, eventTypeId: MEDIA_STORM };
      return { absorbed, kept, from, into, elsewhere, dismissal, exclusion, earlierExit };
    };

    beforeEach(async () => {
      clock = fixedClock(toEpochMs(CREATED - DAY_MS));
      onTestFinished(installFakeClock(clock));
      const database = await createTestDatabase();
      onTestFinished(database.close);
      ({ db } = database);
      await insertEventType(db);
      await insertLeagueSeason(db, '2026-27');
      await insertPlayer(db);
      ({ gameId } = await teamOneGameOn(db, '2026-11-10'));
      await db
        .update(games)
        .set({ scheduledStartAt: new Date(TIP_OFF) })
        .where(eq(games.id, gameId));
    }, DATABASE_TEST_TIMEOUT_MS);

    it('[SUI-17] [DET-47] [CL-SUI-16] [CL-SUI-19] records the exit of the absorbed case, tied to the kept event, moves its decisions, then repoints whatever names the absorbed event', async () => {
      const world = await merging();
      const into = world.kept.trackedCaseId;

      await expect(mergeAt(AFTER, world.from, world.into)).resolves.toStrictEqual(ok(undefined));

      await expect(exits()).resolves.toStrictEqual([
        { ...world.earlierExit, playerEventId: world.into },
        { ...EXIT_VALUES, playerEventId: world.into },
      ]);
      await expect(decisions()).resolves.toStrictEqual([
        { ...world.elsewhere, playerEventId: world.into },
        { ...world.dismissal, trackedCaseId: into, playerEventId: world.into },
        { ...world.exclusion, trackedCaseId: into },
      ]);
    });

    it('[SUI-17] [DET-47] [CL-SUI-16] records no exit a millisecond before the start, its decisions moving and the repoint made all the same', async () => {
      const world = await merging();
      const into = world.kept.trackedCaseId;

      await mergeAt(TIP_OFF - 1, world.from, world.into);

      await expect(exits()).resolves.toStrictEqual([
        { ...world.earlierExit, playerEventId: world.into },
      ]);
      await expect(decisions()).resolves.toStrictEqual([
        { ...world.elsewhere, playerEventId: world.into },
        { ...world.dismissal, trackedCaseId: into, playerEventId: world.into },
        { ...world.exclusion, trackedCaseId: into },
      ]);
    });

    it('[SUI-17] [DET-47] [CL-SUI-16] only repoints when the absorbed event shares its case with another event', async () => {
      const world = await merging();
      await detectedIn(world.absorbed.caseId);

      await mergeAt(AFTER, world.from, world.into);

      await expect(exits()).resolves.toStrictEqual([
        { ...world.earlierExit, playerEventId: world.into },
      ]);
      await expect(decisions()).resolves.toStrictEqual([
        { ...world.elsewhere, playerEventId: world.into },
        { ...world.dismissal, playerEventId: world.into },
        world.exclusion,
      ]);
    });

    it('[SUI-17] [DET-47] [CL-SUI-16] only repoints when both events share one case', async () => {
      const world = await merging();
      const into = await detectedIn(world.absorbed.caseId);

      await mergeAt(AFTER, world.from, into);

      await expect(exits()).resolves.toStrictEqual([{ ...world.earlierExit, playerEventId: into }]);
      await expect(decisions()).resolves.toStrictEqual([
        { ...world.elsewhere, playerEventId: into },
        { ...world.dismissal, playerEventId: into },
        world.exclusion,
      ]);
    });

    it.each([
      ['the absorbed event', 'from'],
      ['the kept event', 'into'],
    ] as const)(
      '[SUI-17] [DET-47] [CL-SUI-16] only repoints when %s has no case',
      async (_name, caseless) => {
        const world = await merging();
        const other = await detectedIn(null);
        const [from, into] = caseless === 'from' ? [other, world.into] : [world.from, other];
        await insertTrackedDecision(db, {
          trackedCaseId: world.kept.trackedCaseId,
          overrides: { ...DISMISSAL, playerEventId: from },
        });
        const before = await decisions();

        await mergeAt(AFTER, from, into);

        await expect(exits()).resolves.toStrictEqual([
          { ...world.earlierExit, playerEventId: caseless === 'from' ? world.from : into },
        ]);
        await expect(decisions()).resolves.toStrictEqual(
          before.map((row) => (row.playerEventId === from ? { ...row, playerEventId: into } : row)),
        );
      },
    );

    it('[SUI-17] [DET-47] [CL-SUI-16] records the exit and leaves the decisions to cascade when the kept event’s case is not tracked', async () => {
      const absorbed = await caseOf(gameId);
      const kept = await caseOf(null, false);
      const from = await detectedIn(absorbed.caseId);
      const into = await detectedIn(kept.caseId);
      const exclusion = await decided(absorbed.trackedCaseId);

      await mergeAt(AFTER, from, into);

      await expect(exits()).resolves.toStrictEqual([{ ...EXIT_VALUES, playerEventId: into }]);
      await expect(decisions()).resolves.toStrictEqual([exclusion]);
    });

    it.each([
      ['the absorbed event is gone', 'from'],
      ['the kept event is gone', 'into'],
      ['both events are one', 'same'],
    ] as const)('[SUI-17] [DET-47] writes nothing when %s', async (_name, pair) => {
      const world = await merging();
      const before = { exits: await exits(), decisions: await decisions() };
      const pairs = {
        from: [MISSING, world.into],
        into: [world.from, MISSING],
        same: [world.from, world.from],
      } as const;
      const [from, into] = pairs[pair];

      await expect(mergeAt(AFTER, from, into)).resolves.toStrictEqual(ok(undefined));

      expect({ exits: await exits(), decisions: await decisions() }).toStrictEqual(before);
    });

    it('[SUI-17] [CL-SUI-16] [CL-SUI-19] leaves the same exit and the same decisions on the surviving or kept case through a regrouping and a merge', async () => {
      const [other] = await db
        .select({ id: games.id })
        .from(games)
        .where(ne(games.id, gameId))
        .limit(1);
      const otherGame = required(other).id;
      await db
        .update(games)
        .set({ scheduledStartAt: new Date(TIP_OFF) })
        .where(eq(games.id, otherGame));
      /** A case that goes, measured at `measuredGameId`, with its two decisions, and the case that takes them. */
      const goingWithDecisions = async (measuredGameId: number) => {
        const going = await caseOf(measuredGameId);
        const taking = await caseOf(null);
        await decided(going.trackedCaseId, GAME_CHANGE);
        await decided(going.trackedCaseId);
        return { going, taking };
      };
      const regrouped = await goingWithDecisions(gameId);
      const moved = await detectedIn(regrouped.taking.caseId);
      const merged = await goingWithDecisions(otherGame);
      const from = await detectedIn(merged.going.caseId);
      const into = await detectedIn(merged.taking.caseId);
      clock.advance(AFTER - clock.now());

      await db.transaction(async (tx) =>
        moveCaseReferences(tx, {
          emptiedCaseId: regrouped.going.caseId,
          emptiedEventIds: [moved],
          survivingCaseId: regrouped.taking.caseId,
        }),
      );
      await mergeAt(AFTER, from, into);
      const ofCase = async (trackedCaseId: number) =>
        db
          .select({
            kind: trackedCaseDecisions.kind,
            effect: trackedCaseDecisions.effect,
            replacedGameStartAt: trackedCaseDecisions.replacedGameStartAt,
          })
          .from(trackedCaseDecisions)
          .where(eq(trackedCaseDecisions.trackedCaseId, trackedCaseId))
          .orderBy(asc(trackedCaseDecisions.id));

      await expect(exits()).resolves.toStrictEqual([
        { ...EXIT_VALUES, playerEventId: moved },
        { ...EXIT_VALUES, playerEventId: into },
      ]);
      const expected = [
        GAME_CHANGE,
        { kind: 'case_excluded', effect: 'exit', replacedGameStartAt: null },
      ];
      await expect(ofCase(regrouped.taking.trackedCaseId)).resolves.toStrictEqual(expected);
      await expect(ofCase(merged.taking.trackedCaseId)).resolves.toStrictEqual(expected);
    });
  },
);
