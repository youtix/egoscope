import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  boxScores,
  cases,
  createTestDatabase,
  events,
  games,
  regroupingExits,
  trackedCaseDecisions,
} from '@/lib/db';
import { ok } from '@/lib/result';
import { processRecalculationJobs, requestRecalculation } from '@/lib/sensitivity';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertAwaitingCase,
  insertBoxScores,
  insertCalendarCase,
  insertDetectedEvent,
  insertEventType,
  insertForecastVersion,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  insertTrackedCase,
  insertTrackedDecision,
  leaguePlayerId,
  MEDIA_STORM,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { moveCaseReferences } from './references';
import { required } from './stored-values';

import type { Database, trackedCases } from '@/lib/db';
import type { Regrouping } from '@/lib/sensitivity';
import type { StatsSourceAccess } from '@/lib/stats-source';
import type { FixedClock } from '@/lib/time';

// The recalculation of the run test reads the shared fake statistics source.
vi.mock(import('@/lib/stats-source'), async (importOriginal) => {
  const original = await importOriginal();
  const access = (): StatsSourceAccess => ({ ok: true, source: original.fakeStatsSource() });
  return { ...original, statsSource: vi.fn(access) };
});

const P01 = leaguePlayerId('p01');
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
// His game of 10 November, at 19:30 in New York, his case, detected two days before, and the
// regrouping, two hours after the start.
const TIP_OFF = toEpochMs(Date.UTC(2026, 10, 11, 0, 30));
const CREATED = toEpochMs(TIP_OFF - 2 * DAY_MS);
const AFTER = toEpochMs(TIP_OFF + 2 * HOUR_MS);
// The season of the run test, and 1 July 2025 at noon UTC, after it: the clock of that test.
const PAST_SEASON = '2024-25';
const SEASON_OVER = toEpochMs(Date.UTC(2025, 6, 1, 12));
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
// His case once its statistics are pending after the game: a measured game, no gap.
const PENDING = { status: 'awaiting_game', statusReason: 'statistics_pending' } as const;
// His case before any game: no measured game.
const NO_GAME = {
  status: 'awaiting_game',
  statusReason: 'game_not_played_yet',
  measuredGameId: null,
} as const;
// The forecast of decrease of a tracked case, frozen at the start.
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

/**
 * The exit expected of his media storm, tied to `playerEventId`: his frozen forecast of
 * decrease and the opposite of his gap of 0.5.
 */
const exitOf = (playerEventId: number) => ({
  playerEventId,
  playerId: P01,
  eventTypeId: MEDIA_STORM,
  overallSubrow: 'probable_profile',
  gapInForecastDirection: -0.5,
});

describe('the regrouping reaction of tracking', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  type CaseColumns = Partial<typeof cases.$inferInsert>;
  type TrackedColumns = Partial<typeof trackedCases.$inferInsert>;
  let db: Database;
  let clock: FixedClock;
  let gameId: number;

  /**
   * His media storm case created two days before his game of 10 November, `MEASURED` there
   * unless `state` says otherwise, and its tracked case with `tracked`'s columns and version 1,
   * without forecast, at its creation.
   */
  const emptiedCase = async (state: CaseColumns = MEASURED, tracked: TrackedColumns = {}) => {
    const overrides = { createdAt: new Date(CREATED), measuredGameId: gameId, ...state };
    const { id: caseId } = await insertAwaitingCase(db, { playerId: P01, overrides });
    const { id } = await insertTrackedCase(db, { caseId, overrides: tracked });
    const effectiveAt = new Date(CREATED);
    await insertForecastVersion(db, { trackedCaseId: id, overrides: { effectiveAt } });
    return { caseId, trackedCaseId: id };
  };
  /** A media storm case of his awaiting its game, tracked unless `isTracked` is false. */
  const survivingCase = async (isTracked = true) => {
    const overrides: CaseColumns = isTracked ? {} : { origin: 'historical' };
    const { id: caseId } = await insertAwaitingCase(db, { playerId: P01, overrides });
    const tracked = isTracked ? await insertTrackedCase(db, { caseId }) : null;
    return { caseId, trackedCaseId: tracked?.id ?? null };
  };
  /** A detected storm of his, recorded at `createdAt`, in the case `caseId`, where the write put it. */
  const detectedIn = async (caseId: number, createdAt: number = CREATED) => {
    const at = new Date(createdAt);
    const overrides = { caseId, createdAt: at, referenceAt: at };
    const event = await insertDetectedEvent(db, { playerId: P01, overrides });
    return event.id;
  };
  /** An imported storm of his in the case `caseId`. */
  const importedIn = async (caseId: number) => {
    const request = await insertRequest(db, { playerId: P01 });
    const { id: originImportId } = await insertImport(db, { request });
    const event = await insertHistoricalEvent(db, {
      playerId: P01,
      originImportId,
      overrides: { caseId, createdAt: new Date(CREATED) },
    });
    return event.id;
  };
  /** The reaction run at `at`, in a transaction of its own. */
  const regroupAt = async (at: number, regrouping: Regrouping) => {
    clock.advance(at - clock.now());
    return db.transaction(async (tx) => moveCaseReferences(tx, regrouping));
  };
  /** The reaction to the regrouping of `emptiedCaseId` into `survivingCaseId`, run after the start. */
  const regroup = async (
    emptiedCaseId: number,
    emptiedEventIds: readonly number[],
    survivingCaseId: number,
  ) => regroupAt(AFTER, { emptiedCaseId, emptiedEventIds, survivingCaseId });
  /** The exits, each matched on every column but its identifier. */
  const exits = async () => db.select().from(regroupingExits).orderBy(asc(regroupingExits.id));
  /** The decisions in their order of recording, with what a move keeps of each. */
  const decisions = async () => {
    const { id, trackedCaseId, playerEventId, replacedGameStartAt } = trackedCaseDecisions;
    const columns = { id, trackedCaseId, playerEventId, replacedGameStartAt };
    return db.select(columns).from(trackedCaseDecisions).orderBy(asc(id));
  };
  /** A decision on the tracked case, as `decisions` reads it. */
  const decided = async (trackedCaseId: number, overrides = {}) => {
    const { id, playerEventId, replacedGameStartAt } = await insertTrackedDecision(db, {
      trackedCaseId,
      overrides,
    });
    return { id, trackedCaseId, playerEventId, replacedGameStartAt };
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
    await insertBoxScores(db, { playerId: P01, source: 'p01', season: '2026-27' });
    ({ gameId } = await teamOneGameOn(db, '2026-11-10'));
    await db
      .update(games)
      .set({ scheduledStartAt: new Date(TIP_OFF) })
      .where(eq(games.id, gameId));
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[SUI-17] [CL-SUI-16] [CL-SUI-19] records the exit of a tracked case emptied after its start and moves its decisions to the surviving case, each keeping its id and the start it recorded', async () => {
    const emptied = await emptiedCase(MEASURED, FROZEN_DECREASE);
    const surviving = await survivingCase();
    const into = required(surviving.trackedCaseId);
    const own = await decided(into);
    const moved = await detectedIn(surviving.caseId);
    const change = await decided(emptied.trackedCaseId, { ...GAME_CHANGE, playerEventId: moved });
    const exclusion = await decided(emptied.trackedCaseId);
    const regrouping = {
      emptiedCaseId: emptied.caseId,
      emptiedEventIds: [moved],
      survivingCaseId: surviving.caseId,
    };

    await expect(regroupAt(AFTER, regrouping)).resolves.toStrictEqual(ok(undefined));

    await expect(exits()).resolves.toMatchObject([exitOf(moved)]);
    await expect(decisions()).resolves.toStrictEqual([
      own,
      { ...change, trackedCaseId: into },
      { ...exclusion, trackedCaseId: into },
    ]);
  });

  it('[SUI-17] [CL-SUI-16] ties the exit to the first detected event of the emptied events, in their order of recording, past an imported one', async () => {
    const emptied = await emptiedCase(MEASURED, FROZEN_DECREASE);
    const surviving = await survivingCase();
    const later = await detectedIn(surviving.caseId, CREATED + HOUR_MS);
    const earlier = await detectedIn(surviving.caseId);
    const imported = await importedIn(surviving.caseId);
    const emptiedEventIds = [imported, earlier, later];

    await regroupAt(AFTER, {
      emptiedCaseId: emptied.caseId,
      emptiedEventIds,
      survivingCaseId: surviving.caseId,
    });

    await expect(exits()).resolves.toMatchObject([exitOf(earlier)]);
  });

  it('[SUI-17] [CL-SUI-16] records no exit for a case left with imported events only, the stated limit, and still moves its decisions', async () => {
    const emptied = await emptiedCase(MEASURED, FROZEN_DECREASE);
    const surviving = await survivingCase();
    const imported = await importedIn(surviving.caseId);
    const exclusion = await decided(emptied.trackedCaseId);

    await regroup(emptied.caseId, [imported], surviving.caseId);

    await expect(exits()).resolves.toMatchObject([]);
    await expect(decisions()).resolves.toStrictEqual([
      { ...exclusion, trackedCaseId: surviving.trackedCaseId },
    ]);
  });

  it('[SUI-17] [CL-SUI-13] [CL-SUI-16] records nothing a millisecond before the start, its decisions moving all the same, and the exit at the start itself', async () => {
    const emptied = await emptiedCase(MEASURED, FROZEN_DECREASE);
    const surviving = await survivingCase();
    const moved = await detectedIn(surviving.caseId);
    const exclusion = await decided(emptied.trackedCaseId);
    const regrouping = {
      emptiedCaseId: emptied.caseId,
      emptiedEventIds: [moved],
      survivingCaseId: surviving.caseId,
    };

    await regroupAt(TIP_OFF - 1, regrouping);
    const before = { exits: await exits(), decisions: await decisions() };
    await regroupAt(TIP_OFF, regrouping);

    expect(before).toStrictEqual({
      exits: [],
      decisions: [{ ...exclusion, trackedCaseId: surviving.trackedCaseId }],
    });
    await expect(exits()).resolves.toMatchObject([exitOf(moved)]);
  });

  it('[SUI-17] [CL-SUI-16] records no exit for a case without a measured game, even after its game’s start, and moves its decisions', async () => {
    const emptied = await emptiedCase(NO_GAME);
    const surviving = await survivingCase();
    const moved = await detectedIn(surviving.caseId);
    const exclusion = await decided(emptied.trackedCaseId);

    await regroup(emptied.caseId, [moved], surviving.caseId);

    await expect(exits()).resolves.toMatchObject([]);
    await expect(decisions()).resolves.toStrictEqual([
      { ...exclusion, trackedCaseId: surviving.trackedCaseId },
    ]);
  });

  it('[SUI-17] [CL-SUI-16] records nothing for an emptied case that is not tracked', async () => {
    const overrides = { ...MEASURED, measuredGameId: gameId, origin: 'historical' } as const;
    const emptied = await insertAwaitingCase(db, { playerId: P01, overrides });
    const surviving = await survivingCase();
    const moved = await detectedIn(surviving.caseId);

    await regroup(emptied.id, [moved], surviving.caseId);

    await expect(exits()).resolves.toMatchObject([]);
  });

  it('[SUI-17] [CL-SUI-16] records the exit into a historical surviving case, whose decisions cascade with the emptied case', async () => {
    const emptied = await emptiedCase(MEASURED, FROZEN_DECREASE);
    const surviving = await survivingCase(false);
    const moved = await detectedIn(surviving.caseId);
    const exclusion = await decided(emptied.trackedCaseId);

    await regroup(emptied.caseId, [moved], surviving.caseId);
    const kept = await decisions();
    await db.delete(cases).where(eq(cases.id, emptied.caseId));

    expect(kept).toStrictEqual([exclusion]);
    await expect(exits()).resolves.toMatchObject([exitOf(moved)]);
    await expect(decisions()).resolves.toStrictEqual([]);
  });

  it('[SUI-17] [CL-SUI-16] moves the decisions to the surviving case of a write that scattered the events, the exit tied to an event of another case', async () => {
    const emptied = await emptiedCase(MEASURED, FROZEN_DECREASE);
    const surviving = await survivingCase();
    const imported = await importedIn(surviving.caseId);
    const other = await survivingCase();
    const detected = await detectedIn(other.caseId);
    const others = await decided(required(other.trackedCaseId));
    const exclusion = await decided(emptied.trackedCaseId);

    await regroup(emptied.caseId, [imported, detected], surviving.caseId);

    await expect(exits()).resolves.toMatchObject([exitOf(detected)]);
    await expect(decisions()).resolves.toStrictEqual([
      others,
      { ...exclusion, trackedCaseId: surviving.trackedCaseId },
    ]);
  });
});

describe(
  'the regrouping reaction in a recalculation run',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    it('[SUI-17] [CL-SUI-16] ties the exit to a calendar-derived event measured without a gap and moves the decisions when a real run regroups a birthday', async () => {
      onTestFinished(installFakeClock(fixedClock(SEASON_OVER)));
      const database = await createTestDatabase();
      onTestFinished(database.close);
      const { db } = database;
      await insertLeagueSeason(db, PAST_SEASON);
      const { id: playerId } = await insertPlayer(db, { source: 'p01' });
      await insertBoxScores(db, { playerId, source: 'p01', season: PAST_SEASON });
      const played = await db
        .select({ id: games.id, day: games.gameDayOn, start: games.scheduledStartAt })
        .from(boxScores)
        .innerJoin(games, eq(games.id, boxScores.gameId))
        .where(eq(boxScores.playerId, playerId))
        .orderBy(asc(games.scheduledStartAt))
        .limit(2);
      const measured = required(played[0]);
      const next = required(played[1]);
      const { case: birthday, event } = await insertCalendarCase(db, {
        playerId,
        derivedGameId: measured.id,
        createdAt: toEpochMs(measured.start.getTime() - DAY_MS),
      });
      await db
        .update(cases)
        .set({ measuredGameId: measured.id, ...PENDING })
        .where(eq(cases.id, birthday.id));
      const emptied = await insertTrackedCase(db, {
        caseId: birthday.id,
        overrides: FROZEN_DECREASE,
      });
      const decision = await insertTrackedDecision(db, { trackedCaseId: emptied.id });
      const kept = await insertAwaitingCase(db, {
        playerId,
        overrides: { ...PENDING, eventTypeId: BIRTHDAY, measuredGameId: next.id },
      });
      const into = await insertTrackedCase(db, { caseId: kept.id });
      // The birthday's derivation moves it to his next game, whose case the core keeps.
      await db
        .update(events)
        .set({ derivedGameId: next.id, referenceDateOn: next.day })
        .where(eq(events.id, event.id));
      const scope = { kind: 'event_or_case_change', playerIds: [playerId] } as const;
      await db.transaction(async (tx) =>
        requestRecalculation(tx, scope, 'event_corrected_or_removed'),
      );
      const ctx = { db, budget: { endsAt: toEpochMs(SEASON_OVER + HOUR_MS) } };

      let progress = await processRecalculationJobs(ctx, [moveCaseReferences]);
      while (progress.ok && progress.value.kind === 'more') {
        progress = await processRecalculationJobs(ctx, [moveCaseReferences]);
      }

      expect(progress).toStrictEqual(ok({ kind: 'done' }));
      await expect(
        db.select({ id: cases.id }).from(cases).where(eq(cases.id, birthday.id)),
      ).resolves.toStrictEqual([]);
      await expect(db.select().from(regroupingExits)).resolves.toMatchObject([
        {
          playerEventId: event.id,
          playerId,
          eventTypeId: BIRTHDAY,
          overallSubrow: 'probable_profile',
          gapInForecastDirection: null,
        },
      ]);
      await expect(db.select().from(trackedCaseDecisions)).resolves.toMatchObject([
        { id: decision.id, trackedCaseId: into.id },
      ]);
    });
  },
);
