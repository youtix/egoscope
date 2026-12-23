import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { boxScores, cases, createTestDatabase, games } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAwaitingCase,
  insertBoxScores,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  insertTrackedCase,
  insertValidCase,
  leaguePlayerId,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { trackedCaseColumns } from './tracked-case-columns';

import type { Database, trackedCases } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

// Sunday 8 November 2026, noon in New York: team 1 played on the 1st, the 4th and the 7th.
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const P01 = leaguePlayerId('p01');
const HEADERS = [
  'recorded_in_time',
  'forecast_source',
  'forecast_level',
  'forecast_direction',
  'forecast_announced_gap',
  'forecast_late',
  'category',
];
const NOTHING = HEADERS.map(() => null);
// The stored forecasts of the player's profile and of the type's general trend (SUI-08).
const PROFILE = {
  forecastSource: 'player_profile',
  forecastLevel: 'probable',
  forecastDirection: 'increase',
  announcedMeanGap: 0.8,
  forecastCaseCount: 6,
  forecastProfileConfidence: 'medium',
} as const;
const TREND = {
  forecastSource: 'general_trend',
  forecastLevel: 'possible',
  forecastDirection: 'decrease',
  announcedMeanGap: -0.4,
  forecastCaseCount: 11,
  forecastProfileConfidence: 'low',
} as const;

type Game = Readonly<{ gameId: number; scheduledStartAt: EpochMs }>;

/** The columns of a tracked case's freeze, made at the tip-off of `game`. */
function frozenAt(game: Game, state: 'frozen' | 'late' | 'none') {
  return { forecastState: state, forecastFrozenAt: new Date(game.scheduledStartAt) };
}

/** The headers of `columns`, in their order. */
function headersOf(columns: ReturnType<typeof trackedCaseColumns>): readonly string[] {
  return columns.map(([header]) => header);
}

/** A tracked media storm of the player created at `createdAt`, measured at `game`, with `tracked`'s columns. */
async function measuredCase(
  db: Database,
  game: Game,
  {
    createdAt,
    tracked,
  }: Readonly<{ createdAt: number; tracked: Partial<typeof trackedCases.$inferInsert> }>,
) {
  const row = await insertAwaitingCase(db, {
    playerId: P01,
    overrides: {
      createdAt: new Date(createdAt),
      status: 'measured',
      statusReason: null,
      measuredGameId: game.gameId,
      performanceIndex: 14,
      baselineSeason: '2026-27',
      baselinePhase: 'regular_season',
      baselineGameCount: 9,
      baselineMean: 12.4,
      baselineStandardDeviation: 3.1,
      baselineStatus: 'final',
      baselineIsPartial: false,
      normalizedGap: 0.5,
      gapStatus: 'final',
    },
  });
  await insertTrackedCase(db, { caseId: row.id, overrides: tracked });
}

/** The columns of a tracked case of every case, in the order of the cases, as the cases page joins them. */
async function columnsOfCases(db: Database): Promise<readonly (readonly unknown[])[]> {
  const rows = await db
    .select(Object.fromEntries(trackedCaseColumns(2)))
    .from(cases)
    .leftJoin(games, eq(games.id, cases.measuredGameId))
    .orderBy(asc(cases.id));
  return rows.map((row) => HEADERS.map((header) => row[header]));
}

/** The headers that the lot `lot` serves, read by a fresh import under its environment. */
async function servedBy(lot: '1' | '2'): Promise<readonly string[]> {
  vi.stubEnv('EGOSCOPE_LOT', lot);
  vi.resetModules();
  const fresh = await import('./tracked-case-columns');
  return headersOf(fresh.trackedCaseColumns());
}

describe(
  'the columns of a tracked case in the cases spreadsheet',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;

    beforeEach(async () => {
      onTestFinished(installFakeClock(fixedClock(NOW)));
      const database = await createTestDatabase();
      onTestFinished(database.close);
      ({ db } = database);
      await insertEventType(db);
      await insertLeagueSeason(db, '2026-27');
      await insertPlayer(db);
    }, DATABASE_TEST_TIMEOUT_MS);

    it('[TRV-52] [SUI-06] [SUI-10] [SUI-22] gives the recording timing against the measured game, the stored freeze and the category, and nothing without a tracked case', async () => {
      // The historical case comes first, so that no tracked case has the identifier of its case.
      await insertLeagueSeason(db, '2024-25');
      await insertBoxScores(db, { playerId: P01, source: 'p01', season: '2024-25' });
      const [historical] = await db
        .select({ gameId: boxScores.gameId })
        .from(boxScores)
        .innerJoin(games, eq(games.id, boxScores.gameId))
        .where(eq(boxScores.playerId, P01))
        .orderBy(asc(games.scheduledStartAt))
        .limit(1);
      await insertValidCase(db, { playerId: P01, measuredGameId: historical?.gameId ?? 0 });
      await insertBoxScores(db, { playerId: P01, source: 'p01', season: '2026-27' });
      const first = await teamOneGameOn(db, '2026-11-01');
      const fourth = await teamOneGameOn(db, '2026-11-04');
      const seventh = await teamOneGameOn(db, '2026-11-07');
      await measuredCase(db, fourth, {
        createdAt: fourth.scheduledStartAt - 1,
        tracked: { ...frozenAt(fourth, 'frozen'), ...PROFILE, category: 'confirmed' },
      });
      await measuredCase(db, first, {
        createdAt: first.scheduledStartAt,
        tracked: { ...frozenAt(first, 'late'), ...TREND, category: 'neutral' },
      });
      await measuredCase(db, seventh, {
        createdAt: seventh.scheduledStartAt - DAY,
        tracked: { ...frozenAt(seventh, 'none'), forecastSource: 'none' },
      });
      const waiting = await insertAwaitingCase(db, { playerId: P01 });
      await insertTrackedCase(db, { caseId: waiting.id });

      await expect(columnsOfCases(db)).resolves.toStrictEqual([
        NOTHING,
        [true, 'player_profile', 'probable', 'increase', 0.8, false, 'confirmed'],
        [false, 'general_trend', 'possible', 'decrease', -0.4, true, 'neutral'],
        [true, 'none', null, null, null, false, null],
        NOTHING,
      ]);
    });

    it('[TRV-52] adds no column in Lot 1, and reads the lot that the build serves unless given one', async () => {
      expect(headersOf(trackedCaseColumns(1))).toStrictEqual([]);
      expect(headersOf(trackedCaseColumns(2))).toStrictEqual(HEADERS);
      await expect(servedBy('1')).resolves.toStrictEqual([]);
      await expect(servedBy('2')).resolves.toStrictEqual(HEADERS);
    });
  },
);
