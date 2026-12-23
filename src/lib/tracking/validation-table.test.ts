import { desc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  eventTypes,
  followedPlayers,
  outboxFacts,
  parameterChanges,
  parameterOverrides,
  sensitivityProfiles,
  trackedCases,
  verdictHistoryEntries,
} from '@/lib/db';
import { processRecalculationJobs, requestFullRecalculation } from '@/lib/sensitivity';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertAwaitingCase,
  insertAwaitingCaseWithEvent,
  insertBoxScores,
  insertDetectedEvent,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRegroupingExit,
  insertRequest,
  insertSheetEvent,
  insertSheetSection,
  insertSheetSnapshot,
  insertTrackedCase,
  insertTrackedDecision,
  insertWithdrawnEventCount,
  leaguePlayerId,
  MEDIA_STORM,
  setOwnerParam,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { dismissedAt, freezeOf, measuredColumns, PROFILE } from './validation-support';
import { validationTable } from './validation-table';

import type { Game } from './validation-support';
import type { ValidationTable } from './validation-table';
import type { cases, Database, events } from '@/lib/db';
import type { ValidationRow } from '@/lib/stats-engine';

// Sunday 8 November 2026, noon in New York: team 1 played on the 1st, the 4th and the 7th, at
// 19:30 US Eastern (the league's README), the 4th at 00:30 UTC on the 5th.
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const FOURTH_TIP_OFF = toEpochMs(Date.UTC(2026, 10, 5, 0, 30));
const HOUR = 3_600_000;
// An hour after NOW, when the owner changes a parameter.
const LATER = toEpochMs(NOW + 3_600_000);
const DAY = 24 * HOUR;
const P01 = leaguePlayerId('p01');
const P02 = leaguePlayerId('p02');
const ARENA = 'arena-change';
// A gap of 0.5 confirms a forecast of an increase at the threshold of 0.25 (SUI-22), -3 refutes it.
const CONFIRMING = 0.5;
const REFUTING = -3;
// The summary of one gap of 0.5: its mean, the noise of a single case, and twice it around it.
const ONE_CONFIRMING = {
  meanGap: CONFIRMING,
  count: 1,
  expectedNoise: 1,
  rangeLow: -1.5,
  rangeHigh: 2.5,
};
const WITHDRAWN_EVENTS = 3;
// A stored value or an identifier, never a sentence (SUI-29).
const IDENTIFIER = /^[a-z\d_-]+$/u;

const NO_CASE = { withForecast: 0, confirmed: 0, refuted: 0, neutral: 0, noForecast: 0 };
const ONE_CONFIRMED = { ...NO_CASE, withForecast: 1, confirmed: 1 };
const UNTOUCHED = { count: 0, meanGapInForecastDirection: null };
const NOTHING_APART = {
  recordedAfterTipOff: 0,
  excluded: 0,
  notMeasurable: 0,
  awaitingGame: 0,
  exit: UNTOUCHED,
  entry: UNTOUCHED,
  measuredGameChange: UNTOUCHED,
};

type Plan = Readonly<{
  game: Game;
  createdAt?: number;
  publishedAt?: number;
  gap?: number;
  playerId?: string;
  eventTypeId?: string;
  ruled?: Partial<typeof cases.$inferInsert>;
  event?: Partial<typeof events.$inferInsert>;
  freeze?: Partial<typeof trackedCases.$inferInsert>;
}>;

/**
 * A detected media storm, or a case of `eventTypeId`, of the first player or `playerId`,
 * public at `publishedAt` and created at `createdAt`, a day before `game` unless given, measured
 * there with `gap`, 0.5 unless given, final unless `ruled` replaces its columns, with its tracked
 * case, the player's profile frozen at tip-off unless `freeze` stores another.
 */
async function measuredCase(db: Database, plan: Plan) {
  const { game, gap = CONFIRMING, playerId = P01, eventTypeId = MEDIA_STORM } = plan;
  const created = new Date(plan.createdAt ?? game.scheduledStartAt - DAY);
  const published = new Date(plan.publishedAt ?? created.getTime());
  const row = await insertAwaitingCase(db, {
    playerId,
    overrides: {
      eventTypeId,
      createdAt: created,
      referenceInstantAt: published,
      ...measuredColumns(game, gap),
      ...plan.ruled,
    },
  });
  const event = await insertDetectedEvent(db, {
    playerId,
    overrides: {
      caseId: row.id,
      eventTypeId,
      referenceAt: published,
      createdAt: created,
      ...plan.event,
    },
  });
  const tracked = await insertTrackedCase(db, {
    caseId: row.id,
    overrides: plan.freeze ?? freezeOf('frozen', PROFILE, game.scheduledStartAt),
  });
  return { caseId: row.id, trackedCaseId: tracked.id, eventId: event.id };
}

/** The place of a row, its scope then what it is the row of. */
function placeOf(row: ValidationRow): readonly string[] {
  return [
    row.scope,
    ...('subrowKind' in row ? [row.subrowKind] : []),
    ...('playerId' in row ? [row.playerId] : []),
    ...('eventTypeId' in row ? [row.eventTypeId] : []),
  ];
}

/** The row of the table at `place`. */
function rowAt(table: ValidationTable, ...place: readonly string[]): ValidationRow | undefined {
  return table.rows.find((row) => placeOf(row).join(' ') === place.join(' '));
}

/** The places of the rows of the table, in their order. */
function placesOf(table: ValidationTable): readonly string[] {
  return table.rows.map((row) => placeOf(row).join(' '));
}

/** The exits of the row at `place` and its count of regrouping exits. */
function exitOf(table: ValidationTable, ...place: readonly string[]) {
  const row = rowAt(table, ...place);
  return [row?.separateCounts.exit, row?.regroupingExitCount];
}

/** Makes every transaction of `db` record the text of each statement it sends. */
function recordStatements(db: Database, statements: string[]): void {
  const transaction = db.transaction.bind(db);
  vi.spyOn(db, 'transaction').mockImplementation(async (run, config) =>
    transaction(async (tx) => {
      Object.assign(tx._.session, {
        logger: {
          logQuery: (query: string) => {
            statements.push(query);
          },
        },
      });
      return run(tx);
    }, config),
  );
}

/** Every string that `value` holds, however deep. */
function stringsOf(value: unknown): readonly string[] {
  if (typeof value === 'string') {
    return [value];
  }
  return typeof value === 'object' && value !== null
    ? Object.values(value).flatMap((item) => stringsOf(item))
    : [];
}

describe('the validation table', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let games: Readonly<Record<'first' | 'fourth' | 'seventh', Game>>;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertEventType(db);
    await insertLeagueSeason(db, '2026-27');
    await insertPlayer(db);
    await insertBoxScores(db, { playerId: P01, source: 'p01', season: '2026-27' });
    games = {
      first: await teamOneGameOn(db, '2026-11-01'),
      fourth: await teamOneGameOn(db, '2026-11-04'),
      seventh: await teamOneGameOn(db, '2026-11-07'),
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[SUI-25] [CL-SUI-04] heads the rows with the withdrawn-events counter, the last change that affects calculations with its journal entry, and the instant of the read', async () => {
    await insertWithdrawnEventCount(db, WITHDRAWN_EVENTS);
    // `insertLeagueSeason` set the league's baseline of nine games at NOW, a change that affects
    // calculations; the owner changes a threshold an hour later.
    const before = await validationTable(db);
    const restoreClock = installFakeClock(fixedClock(LATER));
    try {
      await setOwnerParam(db, 'tracking.categoryThreshold', 0.3);
    } finally {
      restoreClock();
    }
    const [change] = await db
      .select({ journalEntryId: parameterChanges.journalEntryId })
      .from(parameterChanges)
      .orderBy(desc(parameterChanges.id))
      .limit(1);

    const after = await validationTable(db);

    expect([before.withdrawnEventCount, before.computedAt]).toStrictEqual([WITHDRAWN_EVENTS, NOW]);
    expect(before.lastCalculationChange?.changedAt).toBe(NOW);
    expect(after).toMatchObject({
      withdrawnEventCount: WITHDRAWN_EVENTS,
      lastCalculationChange: { changedAt: LATER, journalEntryId: change?.journalEntryId },
      computedAt: NOW,
    });
    expect(change?.journalEntryId).not.toBe(before.lastCalculationChange?.journalEntryId);
  });

  it('[SUI-29] [CL-SUI-20] reads the whole table in one read-only repeatable-read snapshot', async () => {
    await measuredCase(db, { game: games.first });
    const snapshots = vi.spyOn(db, 'transaction');

    await validationTable(db, { player: P01 });

    expect(snapshots).toHaveBeenCalledExactlyOnceWith(expect.any(Function), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
  });

  it('[SUI-23] [CL-SUI-20] keeps the rows that name the chosen player, type or both, with the overall rows computed over every case', async () => {
    await insertEventType(db, { id: ARENA, name: 'Arena change' });
    await insertPlayer(db, { source: 'p02' });
    await measuredCase(db, { game: games.first });
    await measuredCase(db, { game: games.fourth, eventTypeId: ARENA });
    await measuredCase(db, { game: games.seventh, playerId: P02 });
    const everyOverall = [
      'overall',
      'overall_subrow probable_profile',
      'overall_subrow possible_profile',
      'overall_subrow general_trend',
    ];

    const all = await validationTable(db);
    const ofPlayer = await validationTable(db, { player: P01 });
    const ofType = await validationTable(db, { type: ARENA });
    const ofPair = await validationTable(db, { player: P01, type: MEDIA_STORM });

    expect([ofPlayer, ofType, ofPair].map((table) => placesOf(table))).toStrictEqual([
      [
        ...everyOverall,
        `player ${P01}`,
        `player_type_pair ${P01} ${MEDIA_STORM}`,
        `player_type_pair ${P01} ${ARENA}`,
      ],
      [...everyOverall, `type ${ARENA}`, `player_type_pair ${P01} ${ARENA}`],
      [...everyOverall, `player_type_pair ${P01} ${MEDIA_STORM}`],
    ]);
    expect(placesOf(all)).toHaveLength(everyOverall.length + 2 + 2 + 3);
    for (const table of [ofPlayer, ofType, ofPair]) {
      expect(table.rows.slice(0, everyOverall.length)).toStrictEqual(
        all.rows.slice(0, everyOverall.length),
      );
      expect(rowAt(table, 'overall')?.categoryCounts).toStrictEqual({
        ...NO_CASE,
        withForecast: 3,
        confirmed: 3,
      });
    }
  });

  it('[SUI-25] counts the cases of each row whose stored gap is provisional', async () => {
    await insertEventType(db, { id: ARENA, name: 'Arena change' });
    await measuredCase(db, { game: games.first, ruled: { gapStatus: 'provisional' } });
    await measuredCase(db, { game: games.fourth });
    await measuredCase(db, { game: games.seventh, eventTypeId: ARENA });

    const table = await validationTable(db);

    expect(
      [['overall'], ['player', P01], ['type', MEDIA_STORM], ['type', ARENA]].map(
        (place) => rowAt(table, ...place)?.provisionalGapCount,
      ),
    ).toStrictEqual([1, 1, 1, 0]);
  });

  it('[CA-SUI-02] [SUI-06] counts a case created at 02:00 Eastern the day after its 19:30 game only as recorded after tip-off, beside the case created at 17:00', async () => {
    // Published at 11:00 Eastern on the day of the game, detected at 17:00 that day for the
    // case in time, at 02:00 the next day for the other.
    await measuredCase(db, {
      game: games.first,
      publishedAt: Date.UTC(2026, 10, 1, 16, 0),
      createdAt: Date.UTC(2026, 10, 1, 22, 0),
    });
    await measuredCase(db, {
      game: games.fourth,
      publishedAt: Date.UTC(2026, 10, 4, 16, 0),
      createdAt: Date.UTC(2026, 10, 5, 7, 0),
    });

    const table = await validationTable(db);

    expect(games.fourth.scheduledStartAt).toBe(FOURTH_TIP_OFF);
    for (const place of [
      ['overall'],
      ['type', MEDIA_STORM],
      ['player_type_pair', P01, MEDIA_STORM],
    ]) {
      expect(rowAt(table, ...place)).toMatchObject({
        categoryCounts: ONE_CONFIRMED,
        latePart: { categoryCounts: NO_CASE },
        separateCounts: { ...NOTHING_APART, recordedAfterTipOff: 1 },
      });
    }
  });

  it('[CA-SUI-03] [SUI-10] [CL-SUI-08] counts a case frozen without forecast among the cases without one, then in the late-forecast part once its late forecast is stored', async () => {
    const { trackedCaseId } = await measuredCase(db, {
      game: games.fourth,
      freeze: {
        forecastState: 'none',
        forecastSource: 'none',
        forecastFrozenAt: new Date(FOURTH_TIP_OFF),
        awaitingLateForecast: true,
      },
    });
    const without = await validationTable(db);
    await db
      .update(trackedCases)
      .set({ ...freezeOf('late', PROFILE, NOW), awaitingLateForecast: false })
      .where(eq(trackedCases.id, trackedCaseId));

    const late = await validationTable(db);

    expect(rowAt(without, 'overall')).toMatchObject({
      categoryCounts: { ...NO_CASE, noForecast: 1 },
      latePart: { categoryCounts: NO_CASE },
      separateCounts: NOTHING_APART,
    });
    expect(rowAt(late, 'overall')).toMatchObject({
      categoryCounts: NO_CASE,
      latePart: { categoryCounts: ONE_CONFIRMED },
      separateCounts: NOTHING_APART,
    });
    expect(
      rowAt(late, 'overall_subrow', 'probable_profile')?.latePart.categoryCounts,
    ).toStrictEqual(ONE_CONFIRMED);
  });

  it('[CA-SUI-13] [CL-DET-09] leaves out a case whose event was dismissed before the game, and shows one dismissed after it as an exit with its gap in the forecast direction', async () => {
    await measuredCase(db, { game: games.fourth, event: dismissedAt(FOURTH_TIP_OFF - HOUR) });
    const before = await validationTable(db);
    await measuredCase(db, { game: games.first, event: dismissedAt(NOW - HOUR) });

    const after = await validationTable(db);

    expect(rowAt(before, 'overall')).toMatchObject({
      categoryCounts: NO_CASE,
      separateCounts: NOTHING_APART,
    });
    expect(rowAt(before, 'player_type_pair', P01, MEDIA_STORM)).toBeUndefined();
    for (const place of [['overall'], ['player_type_pair', P01, MEDIA_STORM]]) {
      expect(rowAt(after, ...place)).toMatchObject({
        categoryCounts: NO_CASE,
        separateCounts: {
          ...NOTHING_APART,
          exit: { count: 1, meanGapInForecastDirection: ONE_CONFIRMING },
        },
      });
    }
  });

  it('[CL-DET-09] [CL-DET-15] keeps counting a case whose detected event was dismissed before the game while it holds an imported event, which has no detected status', async () => {
    const { caseId } = await measuredCase(db, {
      game: games.fourth,
      event: dismissedAt(FOURTH_TIP_OFF - HOUR),
    });
    const { id: originImportId } = await insertImport(db, {
      request: await insertRequest(db, { playerId: P01 }),
    });
    await insertHistoricalEvent(db, {
      playerId: P01,
      originImportId,
      overrides: { caseId, referenceDateOn: '2026-11-04' },
    });

    const table = await validationTable(db);

    for (const place of [['overall'], ['player_type_pair', P01, MEDIA_STORM]]) {
      expect(rowAt(table, ...place)).toMatchObject({
        categoryCounts: ONE_CONFIRMED,
        separateCounts: NOTHING_APART,
      });
    }
  });

  it('[CA-SUI-14] [CL-SUI-10] counts a case dismissed before tip-off and reinstated after the game among the cases now in by an entry, never as confirmed or refuted', async () => {
    const { trackedCaseId, eventId } = await measuredCase(db, { game: games.fourth });
    await insertTrackedDecision(db, {
      trackedCaseId,
      overrides: {
        kind: 'event_dismissed',
        playerEventId: eventId,
        decidedAt: new Date(FOURTH_TIP_OFF - HOUR),
      },
    });
    await insertTrackedDecision(db, {
      trackedCaseId,
      overrides: {
        kind: 'event_reinstated',
        effect: 'entry',
        playerEventId: eventId,
        decidedAt: new Date(FOURTH_TIP_OFF + DAY),
      },
    });

    const table = await validationTable(db);

    expect(rowAt(table, 'player_type_pair', P01, MEDIA_STORM)).toMatchObject({
      categoryCounts: NO_CASE,
      latePart: { categoryCounts: NO_CASE },
      separateCounts: {
        ...NOTHING_APART,
        entry: { count: 1, meanGapInForecastDirection: ONE_CONFIRMING },
      },
    });
  });

  it("[ALE-29] judges a case on its frozen forecast, never on its sheet's frozen values, and takes no case from a sheet canceled because its events were dismissed", async () => {
    const judged = await measuredCase(db, { game: games.first });
    const canceled = await measuredCase(db, {
      game: games.fourth,
      gap: REFUTING,
      event: dismissedAt(FOURTH_TIP_OFF - HOUR),
    });
    for (const { eventId, sheet } of [
      { eventId: judged.eventId, sheet: {} },
      {
        eventId: canceled.eventId,
        sheet: { status: 'canceled', cancellationReason: 'all_events_dismissed' } as const,
      },
    ]) {
      const { id: alertSheetId } = await insertAlertSheet(db, { playerId: P01, overrides: sheet });
      const { id: sectionId } = await insertSheetSection(db, { alertSheetId });
      await insertSheetSnapshot(db, {
        owner: { sectionId },
        overrides: { verdictDirection: 'decrease' },
      });
      await insertSheetEvent(db, { sectionId, playerEventId: eventId });
    }
    const statements: string[] = [];
    recordStatements(db, statements);

    const table = await validationTable(db);

    expect(rowAt(table, 'overall')).toMatchObject({
      categoryCounts: ONE_CONFIRMED,
      separateCounts: NOTHING_APART,
    });
    expect([
      statements.length > 0,
      statements.some((text) => text.includes('alert_sheet')),
    ]).toStrictEqual([true, false]);
  });

  it('[SUI-25] [CL-SUI-16] counts a regrouping exit once among the cases now out of the counts of its rows, with its stored gap, read after read and after a recalculation', async () => {
    const { event } = await insertAwaitingCaseWithEvent(db, {
      playerId: P01,
      createdAt: NOW,
      publishedAt: NOW,
    });
    await insertRegroupingExit(db, {
      playerEventId: event.id,
      playerId: P01,
      eventTypeId: MEDIA_STORM,
      overrides: { overallSubrow: 'probable_profile', gapInForecastDirection: CONFIRMING },
    });
    const counted = [{ count: 1, meanGapInForecastDirection: ONE_CONFIRMING }, 1];

    const first = await validationTable(db);
    const second = await validationTable(db);
    await db.transaction(async (tx) => requestFullRecalculation(tx, 'recalculation'));
    const budget = { endsAt: toEpochMs(NOW + DAY) };
    const recalculated = await processRecalculationJobs({ db, budget }, []);
    const afterRecalculation = await validationTable(db);

    expect(recalculated).toStrictEqual({ ok: true, value: { kind: 'done' } });
    expect(second).toStrictEqual(first);
    for (const table of [first, afterRecalculation]) {
      for (const place of [
        ['overall'],
        ['overall_subrow', 'probable_profile'],
        ['type', MEDIA_STORM],
        ['player', P01],
        ['player_type_pair', P01, MEDIA_STORM],
      ]) {
        expect(exitOf(table, ...place)).toStrictEqual(counted);
      }
      expect(exitOf(table, 'overall_subrow', 'general_trend')).toStrictEqual([UNTOUCHED, 0]);
    }
  });

  it('[SUI-29] [CA-SUI-19] with every row refuted, reads the table twice alike through reads alone, changes no player, type, profile, verdict, parameter or fact, and writes no text', async () => {
    await setOwnerParam(db, 'tracking.minTrackedCasesForAssessment', 1);
    const levels = [
      { game: games.first, forecast: PROFILE },
      { game: games.fourth, forecast: { ...PROFILE, level: 'possible' } },
      { game: games.seventh, forecast: { ...PROFILE, source: 'general_trend' } },
    ] as const;
    for (const { game, forecast } of levels) {
      await measuredCase(db, {
        game,
        gap: REFUTING,
        freeze: { ...freezeOf('frozen', forecast, game.scheduledStartAt), category: 'refuted' },
      });
    }
    const stored = async () =>
      Promise.all(
        [
          followedPlayers,
          eventTypes,
          sensitivityProfiles,
          verdictHistoryEntries,
          parameterOverrides,
          parameterChanges,
          outboxFacts,
          trackedCases,
        ].map(async (table) => db.select().from(table)),
      );
    const before = await stored();
    const statements: string[] = [];
    recordStatements(db, statements);

    const first = await validationTable(db);
    const second = await validationTable(db);

    expect(first.rows.map(({ assessment }) => assessment)).toStrictEqual(
      first.rows.map(() => 'refuted'),
    );
    expect(second).toStrictEqual(first);
    expect(await stored()).toStrictEqual(before);
    expect(new Set(statements.map((statement) => statement.split(' ', 1)[0]))).toStrictEqual(
      new Set(['select']),
    );
    expect(stringsOf(first).filter((text) => !IDENTIFIER.test(text))).toStrictEqual([]);
  });
});
