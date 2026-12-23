import { asc, eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { cases, createTestDatabase, events } from '@/lib/db';
import { err, ok } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertDetectedEvent,
  insertHistoricalEvent,
  MEDIA_STORM,
  profiledPlayer,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { writePlayerCases } from './case-store';
import { regroupingsOf } from './case-store-regrouping';

import type { PlayerCaseResults } from './case-store';
import type { CaseRow, Regrouping, RegroupingReactions } from './types';
import type { Database } from '@/lib/db';
import type { EvaluatedCase, PlayerEventId } from '@/lib/stats-engine';
import type { EventRow, ProfiledPlayer } from '@/lib/testing';

const START = toEpochMs(Date.UTC(2026, 10, 25, 9));
const MINUTE_MS = 60_000;
const REFERENCE_AT = toEpochMs(Date.UTC(2025, 0, 10, 8));

describe('the regroupings of a write', () => {
  it('[CL-SUI-16] [CL-VUE-03] gives an emptied case the events it held and the case its one event joined', () => {
    expect(
      regroupingsOf(
        [7],
        [
          { id: 40, caseId: 7 },
          { id: 41, caseId: 8 },
        ],
        [
          { caseId: 8, eventIds: [41] },
          { caseId: 9, eventIds: [40] },
        ],
      ),
    ).toStrictEqual([{ emptiedCaseId: 7, emptiedEventIds: [40], survivingCaseId: 9 }]);
  });

  it('[CL-SUI-16] [SEN-36] lists the events of an emptied case in their order of recording and gives the case of the first, not of the lowest id', () => {
    const stored = [
      { id: 52, caseId: 7 },
      { id: 50, caseId: 7 },
      { id: 51, caseId: 8 },
    ];
    const written = [
      { caseId: 8, eventIds: [50, 51] },
      { caseId: 9, eventIds: [52] },
    ];

    expect(regroupingsOf([7], stored, written)).toStrictEqual([
      { emptiedCaseId: 7, emptiedEventIds: [52, 50], survivingCaseId: 9 },
    ]);
  });

  it('[CL-SUI-16] [CL-VUE-03] gives an emptied case whose events join two cases the case of its first event', () => {
    const stored = [
      { id: 30, caseId: 4 },
      { id: 31, caseId: 4 },
    ];
    const written = [
      { caseId: 5, eventIds: [31] },
      { caseId: 6, eventIds: [30] },
    ];

    expect(regroupingsOf([4], stored, written)).toStrictEqual([
      { emptiedCaseId: 4, emptiedEventIds: [30, 31], survivingCaseId: 6 },
    ]);
  });

  it('[CL-SUI-16] gives no regrouping to an emptied case that held no event of the evaluation', () => {
    const stored = [{ id: 20, caseId: 2 }];
    const written = [{ caseId: 3, eventIds: [20] }];

    expect(regroupingsOf([1, 2], stored, written)).toStrictEqual([
      { emptiedCaseId: 2, emptiedEventIds: [20], survivingCaseId: 3 },
    ]);
  });

  it('[CL-SUI-16] gives no regrouping to an emptied case whose first event no written case holds', () => {
    const stored = [
      { id: 20, caseId: 2 },
      { id: 21, caseId: 2 },
    ];

    expect(regroupingsOf([2], stored, [{ caseId: 3, eventIds: [21] }])).toStrictEqual([]);
  });

  it('[CL-SUI-16] [SEN-36] gives one regrouping per emptied case, in the order of the cases given and each with its own events', () => {
    const stored = [
      { id: 12, caseId: 6 },
      { id: 10, caseId: 5 },
      { id: 11, caseId: 6 },
      { id: 13, caseId: null },
    ];
    const written = [
      { caseId: 8, eventIds: [10, 11] },
      { caseId: 9, eventIds: [12, 13] },
    ];

    expect(regroupingsOf([5, 6], stored, written)).toStrictEqual([
      { emptiedCaseId: 5, emptiedEventIds: [10], survivingCaseId: 8 },
      { emptiedCaseId: 6, emptiedEventIds: [12, 11], survivingCaseId: 9 },
    ]);
  });

  it('[CL-SUI-16] gives no regrouping when no case is emptied', () => {
    expect(regroupingsOf([], [{ id: 1, caseId: 1 }], [{ caseId: 1, eventIds: [1] }])).toStrictEqual(
      [],
    );
  });
});

/** What a reaction read: the regrouping it received, and the events that the emptied case held as its transaction reads them. */
type Seen = Readonly<{
  regrouping: Regrouping;
  held: readonly Readonly<{ id: PlayerEventId; origin: string; caseId: number | null }>[];
}>;

/** A reaction that records the regrouping it receives, and the origin and present case of each event that the emptied case held. */
function seeing(seen: Seen[]): RegroupingReactions {
  return async (tx, regrouping) => {
    const held = await tx
      .select({ id: events.id, origin: events.origin, caseId: events.caseId })
      .from(events)
      .where(inArray(events.id, [...regrouping.emptiedEventIds]))
      .orderBy(asc(events.id));
    seen.push({ regrouping, held });
    return ok(undefined);
  };
}

/** A media storm case measured on `gameId`, holding `eventIds`, as the engine evaluates it. */
function measured(gameId: number, eventIds: readonly [PlayerEventId, ...PlayerEventId[]]) {
  const evaluated: EvaluatedCase = {
    eventTypeId: MEDIA_STORM,
    eventIds,
    origin: 'historical',
    referenceInstantAt: REFERENCE_AT,
    referenceInstantOrigin: 'date_only',
    status: 'measured',
    statusReason: null,
    measuredGameId: gameId,
    teamGamesMissedBefore: 0,
    playingTimeThresholdMinutes: 17.5,
    measuredMinutes: 34.25,
    hasRoundedMinutes: false,
    measuredGameScore: 21.4,
    performanceIndex: 0.625,
    baseline: {
      season: '2024-25',
      phase: 'regular_season',
      gameCount: 20,
      mean: 0.5,
      standardDeviation: 0.1,
      status: 'final',
      isPartial: false,
    },
    normalizedGap: 1.25,
    gapStatus: 'final',
    triggeredCriteria: [],
    opponentStrengthNotEvaluable: false,
    stakesNotEvaluable: false,
    decision: null,
    statusWithoutDecision: null,
    reviewFlags: [],
    isCoOccurring: false,
    coOccurringTypeIds: [],
  };
  return evaluated;
}

describe(
  'the regroupings that a write of a player’s cases gives its reactions',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;
    let world: ProfiledPlayer;

    beforeEach(async () => {
      const database = await createTestDatabase();
      db = database.db;
      const restoreClock = installFakeClock(fixedClock(START));
      world = await profiledPlayer(db);
      return async () => {
        restoreClock();
        await database.close();
      };
    }, DATABASE_TEST_TIMEOUT_MS);

    /** The profiled player's case `index`, its measured game and its one event. */
    function profiled(index: number): Readonly<{ row: CaseRow; gameId: number; event: EventRow }> {
      const row = world.cases.at(index);
      const event = world.events.find(({ caseId }) => caseId === (row?.id ?? null));
      const gameId = row?.measuredGameId ?? undefined;
      if (row === undefined || event === undefined || gameId === undefined) {
        throw new Error(`The profiled case ${String(index)}`);
      }
      return { row, gameId, event };
    }

    /** Writes `evaluated` for the profiled player, in a transaction of its own, with the one reaction `reaction`. */
    async function write(
      evaluated: readonly EvaluatedCase[],
      reaction: RegroupingReactions<string>,
    ) {
      const results: PlayerCaseResults = {
        playerId: world.player.id,
        cases: evaluated,
        precedences: new Map(),
        cause: 'recalculation',
      };
      return db.transaction(async (tx) => writePlayerCases(tx, results, [reaction]));
    }

    /** The instant `minutes` after the profiled player's last event was recorded. */
    function recordedAt(minutes: number): Date {
      const last = Math.max(...world.events.map(({ createdAt }) => createdAt.getTime()));
      return new Date(last + minutes * MINUTE_MS);
    }

    it('[CL-SUI-16] [CL-VUE-03] tells a reaction the events an emptied case held, whose events joined two cases, and where each one went', async () => {
      const [first, second, emptied] = [profiled(0), profiled(1), profiled(2)];
      const detected = await insertDetectedEvent(db, {
        playerId: world.player.id,
        overrides: { caseId: emptied.row.id, createdAt: recordedAt(1) },
      });
      const seen: Seen[] = [];

      const written = await write(
        [
          measured(first.gameId, [first.event.id, emptied.event.id]),
          measured(second.gameId, [second.event.id, detected.id]),
        ],
        seeing(seen),
      );

      expect(written.ok).toBe(true);
      expect(emptied.event.origin).toBe('historical');
      expect(seen).toStrictEqual([
        {
          regrouping: {
            emptiedCaseId: emptied.row.id,
            emptiedEventIds: [emptied.event.id, detected.id],
            survivingCaseId: first.row.id,
          },
          held: [
            { id: emptied.event.id, origin: 'historical', caseId: first.row.id },
            { id: detected.id, origin: 'detected', caseId: second.row.id },
          ],
        },
      ]);
    });

    it('[CL-SUI-16] [CL-VUE-03] [SEN-36] lists the events of an emptied case by the instant they were recorded before their identifier, and gives the case of the first', async () => {
      const [first, second, emptied] = [profiled(0), profiled(1), profiled(2)];
      const earlier = await insertHistoricalEvent(db, {
        playerId: world.player.id,
        originImportId: world.imported.id,
        overrides: {
          caseId: emptied.row.id,
          createdAt: new Date(emptied.event.createdAt.getTime() - MINUTE_MS),
        },
      });
      expect(earlier.id).toBeGreaterThan(emptied.event.id);
      const seen: Seen[] = [];

      await write(
        [
          measured(first.gameId, [first.event.id, earlier.id]),
          measured(second.gameId, [second.event.id, emptied.event.id]),
        ],
        seeing(seen),
      );

      expect(seen.map(({ regrouping }) => regrouping)).toStrictEqual([
        {
          emptiedCaseId: emptied.row.id,
          emptiedEventIds: [earlier.id, emptied.event.id],
          survivingCaseId: first.row.id,
        },
      ]);
    });

    // writePlayerCases, in case-store.ts.
    it('[CL-SUI-16] throws the driver’s error, not the reaction’s failure, when the rollback of a failed write ends in another error', async () => {
      const [first, second, emptied] = [profiled(0), profiled(1), profiled(2)];

      const written = write(
        [
          measured(first.gameId, [first.event.id, emptied.event.id]),
          measured(second.gameId, [second.event.id]),
        ],
        async (savepoint) => {
          vi.spyOn(savepoint, 'rollback').mockImplementation(() => {
            throw new Error('Connection lost');
          });
          await Promise.resolve();
          return err('refused');
        },
      );

      await expect(written).rejects.toThrow('Connection lost');
      await expect(
        db.select({ id: cases.id }).from(cases).where(eq(cases.id, emptied.row.id)),
      ).resolves.toStrictEqual([{ id: emptied.row.id }]);
    });
  },
);
