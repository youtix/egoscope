import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { boxScores, createTestDatabase, eventTypes, games as gameRows } from '@/lib/db';
import {
  applyScenarios,
  DATABASE_TEST_TIMEOUT_MS,
  insertAwaitingCase,
  insertBoxScores,
  insertDetectedEvent,
  insertDetectedTrackedCase,
  insertEventType,
  insertForecastVersion,
  insertLeagueSeason,
  insertPlayer,
  insertRegroupingExit,
  insertTrackedCase,
  insertTrackedDecision,
  insertValidCase,
  leaguePlayerId,
  MEDIA_STORM,
  readInStorageOrder,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { trackedCase } from './queries';
import { required } from './stored-values';
import { validationInput } from './validation-input';
import { dismissedAt, freezeOf, measuredColumns, PROFILE } from './validation-support';

import type { TrackedCase } from './queries';
import type { Game } from './validation-support';
import type { cases, Database, DatabaseResult, events, trackedCases, Transaction } from '@/lib/db';
import type { Forecast, GapStatus } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

// Sunday 8 November 2026, noon in New York: team 1 played on the 1st, the 4th and the 7th, at
// 19:30 US Eastern, and plays next on the 10th (the league's README).
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
// The instant at which the world of the validation table is read, as its own test does.
const WORLD_AT = toEpochMs(Date.UTC(2026, 10, 20, 17, 0));
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const P01 = leaguePlayerId('p01');
const ARENA = 'arena-change';
const GAP = 0.5;
const OTHER_GAP = -0.2;
// The case count above which the statements are counted again, ten times the first.
const FEW_CASES = 3;
const MANY_CASES = 30;

const TREND: Forecast = {
  source: 'general_trend',
  level: 'possible',
  direction: 'decrease',
  announcedMeanGap: -0.4,
  caseCount: 11,
  profileConfidence: 'low',
};

// The databases behind `getDb()` and `getDirectDb()`, which the export test points at its own.
const harness = vi.hoisted(() => ({
  getDb: vi.fn<() => Promise<DatabaseResult>>(),
  getDirectDb: vi.fn<() => Promise<DatabaseResult>>(),
}));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
  getDirectDb: harness.getDirectDb,
}));

// The columns of a tracked case that the cases spreadsheet of Lot 2 adds (TRV-52).
const TRACKED_COLUMNS = [
  'recorded_in_time',
  'forecast_source',
  'forecast_level',
  'forecast_direction',
  'forecast_announced_gap',
  'forecast_late',
  'category',
] as const;

type Plan = Readonly<{
  game: Game;
  gap?: number;
  eventTypeId?: string;
  ruled?: Partial<typeof cases.$inferInsert>;
  event?: Partial<typeof events.$inferInsert>;
  freeze?: Partial<typeof trackedCases.$inferInsert>;
}>;

/**
 * A detected media storm of the first player, or a case of `eventTypeId`, created and public a
 * day before `game` and measured there with `gap`, with its tracked case and its `freeze`.
 */
async function measuredCase(db: Database, plan: Plan) {
  const { game, gap = GAP, eventTypeId = MEDIA_STORM } = plan;
  const created = new Date(game.scheduledStartAt - DAY);
  const row = await insertAwaitingCase(db, {
    playerId: P01,
    overrides: {
      eventTypeId,
      createdAt: created,
      referenceInstantAt: created,
      ...measuredColumns(game, gap),
      ...plan.ruled,
    },
  });
  const event = await insertDetectedEvent(db, {
    playerId: P01,
    overrides: {
      caseId: row.id,
      eventTypeId,
      referenceAt: created,
      createdAt: created,
      ...plan.event,
    },
  });
  const tracked = await insertTrackedCase(db, { caseId: row.id, overrides: plan.freeze ?? {} });
  return { caseId: row.id, trackedCaseId: tracked.id, eventId: event.id };
}

/** The cells of a stored freeze: its source, level, direction, announced gap and lateness. */
function forecastCellsOf(forecast: TrackedCase['forecast']): readonly string[] {
  if (forecast === null) {
    return ['', '', '', '', ''];
  }
  if (forecast.state === 'none') {
    return ['none', '', '', '', 'false'];
  }
  const { source, level, direction, announcedMeanGap } = forecast.forecast;
  return [source, level, direction, String(announcedMeanGap), String(forecast.state === 'late')];
}

/**
 * The cells that the cases spreadsheet holds for a case, as `trackedCase` reads it: its
 * recording timing once its measured game is established, its stored freeze, its category;
 * nothing for a case that is not tracked.
 */
function cellsOf(tracked: TrackedCase | null): readonly string[] {
  if (tracked === null) {
    return TRACKED_COLUMNS.map(() => '');
  }
  const timing = String(tracked.recordingTiming === 'recorded_in_time');
  return [
    tracked.measuredGame === null ? '' : timing,
    ...forecastCellsOf(tracked.forecast),
    tracked.category ?? '',
  ];
}

/** The rows of the cases spreadsheet that a build of Lot 2 exports from `db`, keyed by header. */
async function exportedCases(db: Database): Promise<readonly Readonly<Record<string, string>>[]> {
  harness.getDb.mockResolvedValue({ ok: true, db });
  harness.getDirectDb.mockResolvedValue({ ok: true, db });
  vi.stubEnv('EGOSCOPE_LOT', '2');
  vi.resetModules();
  const { exportPartial } = await import('@/lib/backups');
  const download = await exportPartial('cases');
  const response = new Response(download.ok ? download.value.body : '');
  const text = await response.text();
  const [header = '', ...lines] = text.trimEnd().split('\r\n');
  const headers = header.split(',');
  return lines.map((line) => {
    const cells = line.split(',');
    return Object.fromEntries(headers.map((name, index) => [name, cells[index] ?? '']));
  });
}

/** The outcome of a case measured at `game` with `gap`, final unless `gapStatus` says otherwise. */
const measuredAt = (game: Game, gap: number, gapStatus: GapStatus = 'final') =>
  ({
    status: 'measured',
    measuredGameStartAt: game.scheduledStartAt,
    normalizedGap: gap,
    gapStatus,
  }) as const;

/**
 * The first two games that the first player played in 2024-25, after which the league's lines
 * give him a final baseline: the measured games of his valid historical cases.
 */
async function historicalGames(db: Database): Promise<readonly Game[]> {
  await insertLeagueSeason(db, '2024-25');
  await insertBoxScores(db, { playerId: P01, source: 'p01', season: '2024-25' });
  const rows = await db
    .select({ gameId: gameRows.id, scheduledStartAt: gameRows.scheduledStartAt })
    .from(boxScores)
    .innerJoin(gameRows, eq(gameRows.id, boxScores.gameId))
    .where(eq(boxScores.playerId, P01))
    .orderBy(asc(gameRows.scheduledStartAt))
    .limit(2);
  return rows.map(({ gameId, scheduledStartAt }) => ({
    gameId,
    scheduledStartAt: toEpochMs(scheduledStartAt.getTime()),
  }));
}

/** The scheduled start of the case's expected game, as the read model gives it. */
async function expectedStartOf(db: Database, caseId: number): Promise<EpochMs | null> {
  const tracked = await trackedCase(db, caseId);
  return tracked?.expectedGame?.scheduledStartAt ?? null;
}

/** Makes `tx` record the text of each statement it sends. */
function recordStatements(tx: Transaction, statements: string[]): void {
  Object.assign(tx._.session, {
    logger: {
      logQuery: (query: string) => {
        statements.push(query);
      },
    },
  });
}

/** The statements that reading the input sends, in a transaction of its own. */
async function statementsOfRead(db: Database): Promise<readonly string[]> {
  const statements: string[] = [];
  await db.transaction(async (tx) => {
    recordStatements(tx, statements);
    return validationInput(tx);
  });
  return statements;
}

describe('the input of the validation table', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let games: Readonly<Record<'first' | 'fourth' | 'seventh' | 'tenth', Game>>;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertEventType(db);
    await insertLeagueSeason(db, '2026-27');
    await insertPlayer(db);
    // A case without a tracked case comes first, as the cases of Lot 1 do, so that no tracked
    // case has the identifier of its case.
    await insertAwaitingCase(db, { playerId: P01 });
    await insertBoxScores(db, { playerId: P01, source: 'p01', season: '2026-27' });
    games = {
      first: await teamOneGameOn(db, '2026-11-01'),
      fourth: await teamOneGameOn(db, '2026-11-04'),
      seventh: await teamOneGameOn(db, '2026-11-07'),
      tenth: await teamOneGameOn(db, '2026-11-10'),
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[SUI-24] [ALE-29] [CL-SUI-20] passes each tracked case with its stored gap, gap status and freeze, a forecast only when frozen or late, none before the freeze', async () => {
    const frozen = await measuredCase(db, {
      game: games.first,
      freeze: freezeOf('frozen', PROFILE, games.first.scheduledStartAt),
    });
    const late = toEpochMs(games.fourth.scheduledStartAt + DAY);
    const excluded = await measuredCase(db, {
      game: games.fourth,
      gap: OTHER_GAP,
      ruled: { status: 'excluded', statusWithoutDecision: 'measured', gapStatus: 'provisional' },
      freeze: { ...freezeOf('late', TREND, late), category: 'neutral' },
    });
    const none = await measuredCase(db, {
      game: games.seventh,
      freeze: {
        forecastState: 'none',
        forecastSource: 'none',
        forecastFrozenAt: new Date(games.seventh.scheduledStartAt),
      },
    });
    // Measured before any pass froze it, and waiting for its game: neither is frozen yet, though
    // each has a version of its forecast from before its game, which the read model shows.
    await insertEventType(db, { id: ARENA, name: 'Arena change', status: 'proposed' });
    const unfrozen = await measuredCase(db, { game: games.seventh, eventTypeId: ARENA });
    const waiting = await insertDetectedTrackedCase(db, { playerId: P01 });
    const versionAt = new Date(games.seventh.scheduledStartAt - DAY);
    for (const trackedCaseId of [unfrozen.trackedCaseId, waiting.id]) {
      await insertForecastVersion(db, {
        trackedCaseId,
        overrides: { ...PROFILE, effectiveAt: versionAt },
      });
    }
    const atTipOff = await Promise.all(
      [unfrozen, waiting].map(async ({ caseId }) => trackedCase(db, caseId)),
    );
    const base = (caseId: number, game: Game) => ({
      caseId,
      playerId: P01,
      eventTypeId: MEDIA_STORM,
      createdAt: toEpochMs(game.scheduledStartAt - DAY),
      isCoOccurring: false,
      decisions: [],
      allEventsDismissedAt: null,
    });

    const input = await validationInput(db);

    expect(atTipOff.map((tracked) => tracked?.forecastAtTipOff?.forecast)).toStrictEqual([
      PROFILE,
      PROFILE,
    ]);
    expect(input.trackedCases).toStrictEqual([
      {
        ...base(frozen.caseId, games.first),
        expectedGameStartAt: await expectedStartOf(db, frozen.caseId),
        outcome: measuredAt(games.first, GAP),
        frozenForecast: { state: 'frozen', forecast: PROFILE },
      },
      {
        ...base(excluded.caseId, games.fourth),
        expectedGameStartAt: await expectedStartOf(db, excluded.caseId),
        outcome: { ...measuredAt(games.fourth, OTHER_GAP, 'provisional'), status: 'excluded' },
        frozenForecast: { state: 'late', forecast: TREND },
      },
      {
        ...base(none.caseId, games.seventh),
        expectedGameStartAt: await expectedStartOf(db, none.caseId),
        outcome: measuredAt(games.seventh, GAP),
        frozenForecast: null,
      },
      {
        ...base(unfrozen.caseId, games.seventh),
        eventTypeId: ARENA,
        isCoOccurring: true,
        expectedGameStartAt: await expectedStartOf(db, unfrozen.caseId),
        outcome: measuredAt(games.seventh, GAP),
        frozenForecast: null,
      },
      {
        ...base(waiting.caseId, games.tenth),
        createdAt: NOW,
        expectedGameStartAt: games.tenth.scheduledStartAt,
        outcome: { status: 'awaiting_game', measuredGameStartAt: null },
        frozenForecast: null,
      },
    ]);
  });

  it('[SUI-24] [CL-SUI-20] passes a case without a gap in its own status, with the start of the measured game it already has', async () => {
    const gapless = { normalizedGap: null, gapStatus: null } as const;
    await measuredCase(db, {
      game: games.first,
      ruled: { status: 'awaiting_game', statusReason: 'baseline_building', ...gapless },
    });
    await measuredCase(db, {
      game: games.fourth,
      ruled: { status: 'not_measurable', statusReason: 'box_score_incomplete', ...gapless },
    });

    const input = await validationInput(db);

    expect(input.trackedCases.map(({ outcome }) => outcome)).toStrictEqual([
      { status: 'awaiting_game', measuredGameStartAt: games.first.scheduledStartAt },
      { status: 'not_measurable', measuredGameStartAt: games.fourth.scheduledStartAt },
    ]);
  });

  it('[SUI-17] [CL-SUI-10] [CL-SUI-19] passes the decisions in their recording order, each with its effect, instant and replaced start', async () => {
    const { trackedCaseId, caseId } = await measuredCase(db, { game: games.fourth });
    const start = games.fourth.scheduledStartAt;
    await insertTrackedDecision(db, {
      trackedCaseId,
      overrides: { decidedAt: new Date(start + 2 * DAY) },
    });
    await insertTrackedDecision(db, {
      trackedCaseId,
      overrides: {
        kind: 'reference_date_corrected',
        effect: 'measured_game_change',
        decidedAt: new Date(start + HOUR),
        replacedGameStartAt: new Date(start),
      },
    });

    const input = await validationInput(db);
    const [read] = input.trackedCases;

    expect(read?.caseId).toBe(caseId);
    expect(read?.decisions).toStrictEqual([
      { effect: 'exit', decidedAt: toEpochMs(start + 2 * DAY), replacedGameStartAt: null },
      {
        effect: 'measured_game_change',
        decidedAt: toEpochMs(start + HOUR),
        replacedGameStartAt: start,
      },
    ]);
  });

  it('[CL-DET-09] gives the latest dismissal only when every event of the case is dismissed, and none for a case without an event', async () => {
    const start = games.fourth.scheduledStartAt;
    const one = await measuredCase(db, { game: games.first });
    const both = await measuredCase(db, { game: games.fourth, event: dismissedAt(start - HOUR) });
    await measuredCase(db, { game: games.seventh, event: dismissedAt(start - 2 * HOUR) });
    const eventless = await insertAwaitingCase(db, { playerId: P01 });
    await insertTrackedCase(db, { caseId: eventless.id });
    for (const { caseId, at } of [
      { caseId: one.caseId, at: start },
      { caseId: both.caseId, at: start + HOUR },
    ]) {
      await insertDetectedEvent(db, { playerId: P01, overrides: { caseId, ...dismissedAt(at) } });
    }

    const input = await validationInput(db);

    expect(
      input.trackedCases.map(({ allEventsDismissedAt }) => allEventsDismissedAt),
    ).toStrictEqual([null, toEpochMs(start + HOUR), toEpochMs(start - 2 * HOUR), null]);
  });

  it('[CL-SUI-06] marks a case co-occurring when the player has a case of another validated type on its measured game', async () => {
    await insertEventType(db, { id: ARENA, name: 'Arena change' });
    // The co-occurring cases come last: the last one's identifier is that of no tracked case.
    await measuredCase(db, { game: games.first });
    await measuredCase(db, { game: games.fourth });
    await measuredCase(db, { game: games.fourth, eventTypeId: ARENA });

    const input = await validationInput(db);

    expect(input.trackedCases.map(({ isCoOccurring }) => isCoOccurring)).toStrictEqual([
      false,
      true,
      true,
    ]);
  });

  it('[SUI-25] [CL-SUI-16] [CL-SUI-02] passes the regrouping exits as stored and the measured historical cases only', async () => {
    // An event before the emptied case's, so that the exit has not the identifier of its event.
    await measuredCase(db, { game: games.first });
    const { eventId } = await measuredCase(db, { game: games.seventh });
    await insertRegroupingExit(db, {
      playerEventId: eventId,
      playerId: P01,
      eventTypeId: MEDIA_STORM,
      overrides: { overallSubrow: 'general_trend', gapInForecastDirection: OTHER_GAP },
    });
    const [measured, excluded] = await historicalGames(db);
    const valid = await insertValidCase(db, {
      playerId: P01,
      measuredGameId: required(measured).gameId,
    });
    await insertValidCase(db, {
      playerId: P01,
      measuredGameId: required(excluded).gameId,
      overrides: { status: 'excluded', statusWithoutDecision: 'measured' },
    });

    const input = await validationInput(db);

    expect(input.regroupingExits).toStrictEqual([
      {
        playerEventId: eventId,
        playerId: P01,
        eventTypeId: MEDIA_STORM,
        overallSubrow: 'general_trend',
        gapInForecastDirection: OTHER_GAP,
      },
    ]);
    expect(input.historicalCases).toStrictEqual([
      {
        caseId: valid.id,
        playerId: P01,
        eventTypeId: MEDIA_STORM,
        measuredGameScheduledStartAt: required(measured).scheduledStartAt,
        normalizedGap: valid.normalizedGap,
      },
    ]);
  });

  it('[SUI-23] [CL-SUI-11] [CL-SUI-20] passes every player by display name then identifier, and the types that may have a row by creation then identifier, with their statuses', async () => {
    const [p02, p03, p04] = [leaguePlayerId('p02'), leaguePlayerId('p03'), leaguePlayerId('p04')];
    await insertPlayer(db, { source: 'p03', overrides: { status: 'paused' } });
    await insertPlayer(db, { source: 'p02' });
    await insertPlayer(db, { source: 'p04', overrides: { status: 'withdrawn' } });
    const daysBefore = (days: number) => new Date(NOW - days * DAY);
    await db
      .update(eventTypes)
      .set({ createdAt: new Date(NOW) })
      .where(eq(eventTypes.id, MEDIA_STORM));
    for (const [id, status, days] of [
      ['e-type', 'proposed', 1],
      ['b-type', 'proposed', 1],
      ['a-type', 'withdrawn', 1],
      ['c-type', 'validated', 2],
      ['d-type', 'proposed', 3],
    ] as const) {
      const withdrawal =
        status === 'withdrawn'
          ? ({ withdrawalReasonKind: 'entered', withdrawalReason: 'Too rare to measure.' } as const)
          : {};
      await insertEventType(db, {
        id,
        name: id,
        status,
        createdAt: daysBefore(days),
        ...withdrawal,
      });
    }
    const typed = await insertAwaitingCase(db, {
      playerId: P01,
      overrides: { eventTypeId: 'b-type' },
    });
    await insertTrackedCase(db, { caseId: typed.id });
    const { id: playerEventId } = await insertDetectedEvent(db, { playerId: P01 });
    await insertRegroupingExit(db, { playerEventId, playerId: P01, eventTypeId: 'd-type' });

    const input = await readInStorageOrder(db, async (tx) => validationInput(tx));

    // Ansel Varga, Corwin Ashgrove, then the two Dario Castell, by identifier.
    expect(input.players).toStrictEqual([
      { playerId: P01, status: 'active' },
      { playerId: p04, status: 'withdrawn' },
      { playerId: p02, status: 'active' },
      { playerId: p03, status: 'paused' },
    ]);
    expect(input.eventTypes).toStrictEqual([
      { eventTypeId: 'd-type', status: 'proposed' },
      { eventTypeId: 'c-type', status: 'validated' },
      { eventTypeId: 'a-type', status: 'withdrawn' },
      { eventTypeId: 'b-type', status: 'proposed' },
      { eventTypeId: MEDIA_STORM, status: 'validated' },
    ]);
  });

  it('[SUI-23] sends as many statements for thirty cases of a player as for three', async () => {
    for (let index = 0; index < FEW_CASES; index += 1) {
      await insertDetectedTrackedCase(db, { playerId: P01 });
    }
    const few = await statementsOfRead(db);
    for (let index = FEW_CASES; index < MANY_CASES; index += 1) {
      await insertDetectedTrackedCase(db, { playerId: P01 });
    }

    const many = await statementsOfRead(db);

    const input = await validationInput(db);

    expect(input.trackedCases).toHaveLength(MANY_CASES);
    expect(many).toHaveLength(few.length);
  });
});

describe('the cases spreadsheet of Lot 2', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[TRV-52] [SUI-06] [SUI-10] [SUI-22] writes every tracked case of the world with its recording timing, frozen forecast and category as trackedCase reads them, and nothing for the others', async () => {
    onTestFinished(installFakeClock(fixedClock(WORLD_AT)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    const { db } = database;
    await insertEventType(db);
    await insertPlayer(db);
    // The historical case comes first, so that no tracked case has the identifier of its case.
    const [measured] = await historicalGames(db);
    await insertValidCase(db, { playerId: P01, measuredGameId: required(measured).gameId });
    const applied = await applyScenarios(db, ['validation-table']);
    await insertDetectedTrackedCase(db, { playerId: P01 });

    const rows = await exportedCases(db);
    const cells = rows.map((row) => [row['case_id'], ...TRACKED_COLUMNS.map((name) => row[name])]);
    const expected = await Promise.all(
      rows.map(async (row) => [
        row['case_id'],
        ...cellsOf(await trackedCase(db, Number(row['case_id']))),
      ]),
    );

    expect(applied.ok).toBe(true);
    expect(cells).toStrictEqual(expected);
    // The columns of a tracked case come last, after the core's (operations.md §5.3).
    expect(Object.keys(required(rows[0])).slice(-TRACKED_COLUMNS.length)).toStrictEqual([
      ...TRACKED_COLUMNS,
    ]);
    expect(rows.map(({ origin }) => origin)).toContain('historical');
    expect(rows.map((row) => [row['recorded_in_time'], row['forecast_late']])).toStrictEqual(
      expect.arrayContaining([
        ['true', 'false'],
        ['true', 'true'],
        ['false', 'false'],
        ['', ''],
      ]),
    );
  });
});
