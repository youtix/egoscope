import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, parameterChanges } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertAwaitingCase,
  insertBoxScores,
  insertDetectedEvent,
  insertDetectedTrackedCase,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  insertProfile,
  insertRegroupingExit,
  insertSheetSection,
  insertTrackedCase,
  insertWithdrawnEventCount,
  leaguePlayerId,
  MEDIA_STORM,
  setOwnerParam,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { formatGap } from '@/lib/wording';

import { readValidationScreen } from './queries';

import type { RowSubject, ScreenRow, ValidationScreen } from './queries';
import type { cases, Database, trackedCases } from '@/lib/db';

// Sunday 8 November 2026, noon in New York: team 1 played on the 1st, the 4th and the 7th (the
// league's README).
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17));
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const SEASON = '2026-27';
const P01 = leaguePlayerId('p01');
const P02 = leaguePlayerId('p02');
const P08 = leaguePlayerId('p08');
const ARENA = 'arena-change';
const NO_FILTER = { playerId: null, eventTypeId: null };
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const WITHDRAWN_EVENTS = 3;
const FEW_CASES = 3;
const MANY_CASES = 30;
// A final baseline of nine games, over which a gap of 1 is 3.1 points (SEN-09).
const BASELINE_MEAN = 12.4;
const BASELINE_DEVIATION = 3.1;
const OVERALL_PLACES = [
  'overall',
  'overall_subrow probable_profile',
  'overall_subrow possible_profile',
  'overall_subrow general_trend',
];

type Game = Awaited<ReturnType<typeof teamOneGameOn>>;

/** The columns of a tracked case whose forecast, an increase of the player's probable profile, froze at the start of `game`. */
const frozenAt = (game: Game): Partial<typeof trackedCases.$inferInsert> => ({
  forecastState: 'frozen',
  forecastSource: 'player_profile',
  forecastLevel: 'probable',
  forecastDirection: 'increase',
  announcedMeanGap: 0.8,
  forecastCaseCount: 6,
  forecastProfileConfidence: 'medium',
  forecastFrozenAt: new Date(game.scheduledStartAt),
});

/** A media storm of the first player, detected the day before `game` and measured there with `gap`, final unless `ruled` says otherwise. */
async function insertMeasuredCase(
  db: Database,
  {
    game,
    gap,
    ruled,
  }: Readonly<{ game: Game; gap: number; ruled?: Partial<typeof cases.$inferInsert> }>,
): Promise<void> {
  const createdAt = new Date(game.scheduledStartAt - DAY_MS);
  const row = await insertAwaitingCase(db, {
    playerId: P01,
    overrides: {
      createdAt,
      referenceInstantAt: createdAt,
      status: 'measured',
      statusReason: null,
      measuredGameId: game.gameId,
      performanceIndex: BASELINE_MEAN + gap * BASELINE_DEVIATION,
      baselineSeason: SEASON,
      baselinePhase: 'regular_season',
      baselineGameCount: 9,
      baselineMean: BASELINE_MEAN,
      baselineStandardDeviation: BASELINE_DEVIATION,
      baselineStatus: 'final',
      baselineIsPartial: false,
      normalizedGap: gap,
      gapStatus: 'final',
      ...ruled,
    },
  });
  await insertDetectedEvent(db, {
    playerId: P01,
    overrides: { caseId: row.id, referenceAt: createdAt, createdAt },
  });
  await insertTrackedCase(db, { caseId: row.id, overrides: frozenAt(game) });
}

/** An alert sheet of the player on a type, produced `hoursAgo` hours before NOW, late unless `isLate` says otherwise; gives its number. */
async function insertSheet(
  db: Database,
  sheet: Readonly<{ playerId: string; eventTypeId: string; hoursAgo: number; isLate?: boolean }>,
): Promise<number> {
  const { playerId, eventTypeId, hoursAgo, isLate = true } = sheet;
  const producedAt = new Date(NOW - hoursAgo * HOUR_MS);
  const { id } = await insertAlertSheet(db, { playerId, overrides: { isLate, producedAt } });
  await insertSheetSection(db, { alertSheetId: id, overrides: { eventTypeId } });
  return id;
}

/** What a row is the row of, in one text: its scope, then its sub-row or its names. */
function placeOf({ subject }: ScreenRow): string {
  return [
    subject.scope,
    ...('subrowKind' in subject ? [subject.subrowKind] : []),
    ...('player' in subject ? [subject.player.name] : []),
    ...('type' in subject ? [subject.type.name] : []),
  ].join(' ');
}

const placesOf = ({ rows }: ValidationScreen): readonly string[] => rows.map((row) => placeOf(row));

/** Each row of the screen with the numbers of its late sheets. */
const sheetsOf = ({ rows }: ValidationScreen) =>
  rows.map((row) => [placeOf(row), row.lateSheetNumbers]);

/** The row of the screen at `place`, as `placeOf` writes it. */
function rowAt(screen: ValidationScreen, place: string): ScreenRow {
  const row = screen.rows.find((candidate) => placeOf(candidate) === place);
  if (row === undefined) {
    throw new Error(`The screen has no row ${place}.`);
  }
  return row;
}

/** Each pair of the screen with whether its profile is stored. */
const storedProfiles = ({ rows }: ValidationScreen) =>
  rows
    .map(({ subject }) => subject)
    .filter(
      (subject): subject is Extract<RowSubject, { scope: 'player_type_pair' }> =>
        subject.scope === 'player_type_pair',
    )
    .map(({ player, type, hasProfile }) => [player.name, type.name, hasProfile]);

/** Notes in `statements` the text of every statement that `db` sends from now on, those of its transactions included. */
function recordStatements(db: Database, statements: string[]): void {
  const logger = {
    logQuery: (query: string) => {
      statements.push(query);
    },
  };
  Object.assign(db._.session, { logger });
  const transaction = db.transaction.bind(db);
  vi.spyOn(db, 'transaction').mockImplementation(async (run, config) =>
    transaction(async (tx) => {
      Object.assign(tx._.session, { logger });
      return run(tx);
    }, config),
  );
}

describe('readValidationScreen', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  // The media storm and the first player, with no season read and no parameter ever changed.
  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertEventType(db);
    await insertPlayer(db);
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The season of the first player, with his lines, and team 1's games of the 1st, the 4th and the 7th. */
  async function playedGames(): Promise<readonly [Game, Game, Game]> {
    await insertLeagueSeason(db, SEASON);
    await insertBoxScores(db, { playerId: P01, source: 'p01', season: SEASON });
    return [
      await teamOneGameOn(db, '2026-11-01'),
      await teamOneGameOn(db, '2026-11-04'),
      await teamOneGameOn(db, '2026-11-07'),
    ];
  }

  it('[CA-SUI-17] [SUI-28] gives a pair with two confirmed cases and a refuted one its mean gap, its range and too few cases to conclude, and its sub-row the same', async () => {
    const [first, fourth, seventh] = await playedGames();
    await insertMeasuredCase(db, { game: first, gap: 0.9 });
    await insertMeasuredCase(db, { game: fourth, gap: -0.4 });
    await insertMeasuredCase(db, { game: seventh, gap: 0.7 });

    const screen = await readValidationScreen(db, NO_FILTER);

    for (const place of [
      'player_type_pair Ansel Varga Media storm',
      'overall_subrow probable_profile',
    ]) {
      const { row } = rowAt(screen, place);
      const gap = row.meanGapInForecastDirection;
      expect(row.categoryCounts).toStrictEqual({
        withForecast: 3,
        confirmed: 2,
        refuted: 1,
        neutral: 0,
        noForecast: 0,
      });
      expect(row.assessment).toStrictEqual({ tooFew: 3 });
      expect(
        [gap?.meanGap, gap?.rangeLow, gap?.rangeHigh].map((value) => formatGap(value ?? NaN)),
      ).toStrictEqual(['+0.40', '−0.75', '+1.55']);
    }
    expect(screen.display.minTrackedCasesForAssessment).toBe(10);
  });

  it('[SUI-23] [CL-SUI-11] [CL-SUI-20] names each row, in the order of the table, the archived rows last, and offers as filters the players and the types that have a row of their own', async () => {
    await insertEventType(db, { id: ARENA, name: 'Arena change' });
    await insertEventType(db, { id: 'proposed-type', name: 'Proposed type', status: 'proposed' });
    await insertPlayer(db, { source: 'p08', overrides: { status: 'withdrawn' } });
    await insertPlayer(db, { source: 'p02' });
    await insertDetectedTrackedCase(db, { playerId: P02 });
    await insertDetectedTrackedCase(db, { playerId: P08 });

    const screen = await readValidationScreen(db, NO_FILTER);

    expect(placesOf(screen)).toStrictEqual([
      ...OVERALL_PLACES,
      'type Media storm',
      'type Arena change',
      'player Ansel Varga',
      'player Dario Castell',
      'player_type_pair Dario Castell Media storm',
      'player Bram Heller',
      'player_type_pair Bram Heller Media storm',
    ]);
    expect(screen.rows.filter(({ row }) => row.archived).map((row) => placeOf(row))).toStrictEqual([
      'player Bram Heller',
      'player_type_pair Bram Heller Media storm',
    ]);
    expect(screen.players).toStrictEqual([
      { id: P01, name: 'Ansel Varga' },
      { id: P02, name: 'Dario Castell' },
      { id: P08, name: 'Bram Heller' },
    ]);
    expect(screen.types).toStrictEqual([
      { id: MEDIA_STORM, name: 'Media storm' },
      { id: ARENA, name: 'Arena change' },
    ]);
    expect([screen.query, screen.total]).toStrictEqual([NO_FILTER, 11]);
  });

  it('[IHM-35] says of each pair whether its profile is stored, for its player and its type together, a pair of a regrouping exit alone included', async () => {
    await insertEventType(db, { id: ARENA, name: 'Arena change' });
    await insertPlayer(db, { source: 'p02' });
    await insertDetectedTrackedCase(db, { playerId: P01 });
    await insertDetectedTrackedCase(db, { playerId: P02 });
    const event = await insertDetectedEvent(db, {
      playerId: P01,
      overrides: { eventTypeId: ARENA },
    });
    await insertRegroupingExit(db, {
      playerEventId: event.id,
      playerId: P01,
      eventTypeId: ARENA,
    });
    await insertProfile(db, { playerId: P01, eventTypeId: MEDIA_STORM });

    const screen = await readValidationScreen(db, NO_FILTER);

    expect(storedProfiles(screen)).toStrictEqual([
      ['Ansel Varga', 'Media storm', true],
      ['Ansel Varga', 'Arena change', false],
      ['Dario Castell', 'Media storm', false],
    ]);
  });

  it('[IHM-35] gives each row the late sheets that correspond to it, the most recently produced first: every one to the overall row, none to its sub-rows', async () => {
    await insertEventType(db, { id: ARENA, name: 'Arena change' });
    await insertPlayer(db, { source: 'p02' });
    await insertDetectedTrackedCase(db, { playerId: P01 });
    await insertDetectedTrackedCase(db, { playerId: P02 });
    const recent = await insertSheet(db, { playerId: P01, eventTypeId: MEDIA_STORM, hoursAgo: 1 });
    const old = await insertSheet(db, { playerId: P01, eventTypeId: MEDIA_STORM, hoursAgo: 9 });
    const arena = await insertSheet(db, { playerId: P01, eventTypeId: ARENA, hoursAgo: 5 });
    const other = await insertSheet(db, { playerId: P02, eventTypeId: MEDIA_STORM, hoursAgo: 3 });
    await insertSheet(db, { playerId: P01, eventTypeId: MEDIA_STORM, hoursAgo: 2, isLate: false });

    const screen = await readValidationScreen(db, NO_FILTER);
    const ofSecondPlayer = await readValidationScreen(db, { playerId: P02, eventTypeId: null });

    const overall = OVERALL_PLACES.map((place, index) => [
      place,
      index === 0 ? [recent, other, arena, old] : [],
    ]);
    expect(sheetsOf(screen)).toStrictEqual([
      ...overall,
      ['type Media storm', [recent, other, old]],
      ['type Arena change', [arena]],
      ['player Ansel Varga', [recent, arena, old]],
      ['player Dario Castell', [other]],
      ['player_type_pair Ansel Varga Media storm', [recent, old]],
      ['player_type_pair Dario Castell Media storm', [other]],
    ]);
    expect(sheetsOf(ofSecondPlayer)).toStrictEqual([
      ...overall,
      ['player Dario Castell', [other]],
      ['player_type_pair Dario Castell Media storm', [other]],
    ]);
  });

  it('[IHM-35] keeps the rows of the player, of the type or of both that the address names, with the options and the total of the full table', async () => {
    await insertEventType(db, { id: ARENA, name: 'Arena change' });
    await insertPlayer(db, { source: 'p02' });
    await insertDetectedTrackedCase(db, { playerId: P01 });
    const full = await readValidationScreen(db, NO_FILTER);
    const filters = [
      {
        query: { playerId: P01, eventTypeId: null },
        kept: ['player Ansel Varga', 'player_type_pair Ansel Varga Media storm'],
      },
      { query: { playerId: null, eventTypeId: ARENA }, kept: ['type Arena change'] },
      {
        query: { playerId: P01, eventTypeId: MEDIA_STORM },
        kept: ['player_type_pair Ansel Varga Media storm'],
      },
      { query: { playerId: P02, eventTypeId: MEDIA_STORM }, kept: [] },
    ];

    for (const { query, kept } of filters) {
      const screen = await readValidationScreen(db, query);

      expect(placesOf(screen)).toStrictEqual([...OVERALL_PLACES, ...kept]);
      expect(screen.query).toStrictEqual(query);
      expect([screen.total, screen.players, screen.types]).toStrictEqual([
        9,
        full.players,
        full.types,
      ]);
    }
    expect(full.total).toBe(9);
  });

  it('[IHM-35] applies no filter for a player or a type without a row of its own, keeps the other one, and reads the table a second time only when one applies', async () => {
    await insertEventType(db, { id: ARENA, name: 'Arena change', status: 'proposed' });
    const reads = vi.spyOn(db, 'transaction');

    const unknown = await readValidationScreen(db, { playerId: UNKNOWN_ID, eventTypeId: ARENA });
    const readsUnfiltered = reads.mock.calls.length;
    const half = await readValidationScreen(db, {
      playerId: "x' or 1=1",
      eventTypeId: MEDIA_STORM,
    });

    expect(unknown.query).toStrictEqual(NO_FILTER);
    expect(unknown.rows).toHaveLength(unknown.total);
    expect(half.query).toStrictEqual({ playerId: null, eventTypeId: MEDIA_STORM });
    expect(placesOf(half)).toStrictEqual([...OVERALL_PLACES, 'type Media storm']);
    expect([readsUnfiltered, reads.mock.calls.length - readsUnfiltered]).toStrictEqual([1, 2]);
  });

  it('[DSN-29] [IHM-51] [CL-SUI-04] gives the withdrawn-events counter, the last change that affects calculations with its journal entry, null before any, and the parameters and the zone in force', async () => {
    const before = await readValidationScreen(db, NO_FILTER);
    await insertWithdrawnEventCount(db, WITHDRAWN_EVENTS);
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
    await setOwnerParam(db, 'sensitivity.countsBelowCases', 15);
    const beforeLast = await db.select().from(parameterChanges);
    await setOwnerParam(db, 'tracking.minTrackedCasesForAssessment', 12);
    const changes = await db.select().from(parameterChanges);
    const last = changes.find(({ id }) => beforeLast.every((change) => change.id !== id));

    const after = await readValidationScreen(db, { playerId: P01, eventTypeId: null });

    expect([before.withdrawnEventCount, before.lastCalculationChange, before.zone]).toStrictEqual([
      0,
      null,
      'Europe/Paris',
    ]);
    expect(before.display).toStrictEqual({
      countsBelowCases: 20,
      minTrackedCasesForAssessment: 10,
    });
    expect([after.withdrawnEventCount, after.zone]).toStrictEqual([
      WITHDRAWN_EVENTS,
      'America/New_York',
    ]);
    expect(after.lastCalculationChange).toStrictEqual({
      changedAt: NOW,
      journalEntryId: last?.journalEntryId,
    });
    expect(after.display).toStrictEqual({ countsBelowCases: 15, minTrackedCasesForAssessment: 12 });
  });

  it('[IHM-35] [SUI-28] gives the rows a case that awaits its game, one that cannot be measured, and one with a provisional gap and the forecast of a probable profile', async () => {
    const [first] = await playedGames();
    await insertDetectedTrackedCase(db, { playerId: P01 });
    await insertDetectedTrackedCase(db, {
      playerId: P01,
      overrides: { status: 'not_measurable', statusReason: 'no_game_within_window' },
    });
    await insertMeasuredCase(db, {
      game: first,
      gap: 0.5,
      ruled: { baselineStatus: 'provisional', gapStatus: 'provisional' },
    });

    const screen = await readValidationScreen(db, NO_FILTER);

    for (const place of ['overall', 'player_type_pair Ansel Varga Media storm']) {
      expect(rowAt(screen, place).row).toMatchObject({
        categoryCounts: { withForecast: 1, confirmed: 1 },
        separateCounts: { awaitingGame: 1, notMeasurable: 1 },
        provisionalGapCount: 1,
      });
    }
    expect(rowAt(screen, 'overall_subrow probable_profile').row).toMatchObject({
      categoryCounts: { withForecast: 1, confirmed: 1 },
      separateCounts: { awaitingGame: 0, notMeasurable: 0 },
      provisionalGapCount: 1,
    });
  });

  it('leaves out the row of a type or of a player added after the names were read, which shows at the next read', async () => {
    await insertDetectedTrackedCase(db, { playerId: P01 });
    const transaction = db.transaction.bind(db);
    vi.spyOn(db, 'transaction').mockImplementationOnce(async (run, config) => {
      // The names are read while this waits for the database, before the type and the player exist.
      await db.$count(parameterChanges);
      await db.$count(parameterChanges);
      await insertEventType(db, { id: ARENA, name: 'Arena change' });
      await insertPlayer(db, { source: 'p02' });
      await insertDetectedTrackedCase(db, { playerId: P02 });
      return transaction(run, config);
    });

    const during = await readValidationScreen(db, NO_FILTER);
    const next = await readValidationScreen(db, NO_FILTER);

    expect(placesOf(during)).toStrictEqual([
      ...OVERALL_PLACES,
      'type Media storm',
      'player Ansel Varga',
      'player_type_pair Ansel Varga Media storm',
    ]);
    expect(during.total).toBe(7);
    expect(next.total).toBe(10);
  });

  it('[IHM-35] sends as many statements for 30 cases and late sheets as for 3, of the same player and type, and for the rows of more types and players without a case', async () => {
    const insertCases = async (count: number): Promise<void> => {
      for (let index = 0; index < count; index += 1) {
        await insertDetectedTrackedCase(db, { playerId: P01 });
        await insertSheet(db, { playerId: P01, eventTypeId: MEDIA_STORM, hoursAgo: index });
      }
    };
    await insertCases(FEW_CASES);
    const statements: string[] = [];
    recordStatements(db, statements);
    const sentBy = async (): Promise<number> => {
      const already = statements.length;
      const screen = await readValidationScreen(db, { playerId: P01, eventTypeId: null });
      expect(screen.rows.at(-1)?.row.separateCounts.awaitingGame).toBe(
        screen.rows.at(-1)?.lateSheetNumbers.length,
      );
      return statements.length - already;
    };

    const forFew = await sentBy();
    await insertCases(MANY_CASES - FEW_CASES);
    const forMany = await sentBy();
    for (const id of ['more-type-1', 'more-type-2', 'more-type-3']) {
      await insertEventType(db, { id, name: `Invented ${id}` });
    }
    await insertPlayer(db, { source: 'p02' });
    const forMoreRows = await sentBy();

    expect(forFew).toBeGreaterThan(0);
    expect([forMany, forMoreRows]).toStrictEqual([forFew, forFew]);
    expect(statements.some((text) => text.includes('alert_sheets'))).toBe(true);
    // Read by the table alone, in its transaction, which the recorder therefore follows.
    expect(statements.some((text) => text.includes('regrouping_exits'))).toBe(true);
  });
});
