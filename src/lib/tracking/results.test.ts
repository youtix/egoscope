import { and, asc, eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  alertSheets,
  boxScores,
  caseCategoryChanges,
  cases,
  caseTriggeredCriteria,
  createTestDatabase,
  events,
  games,
  generalTrends,
  outboxFacts,
  sensitivityProfiles,
  trackedCases,
  trackedGameResults,
} from '@/lib/db';
import { processRecalculationJobs, requestRecalculation } from '@/lib/sensitivity';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertAwaitingCase,
  insertBoxScores,
  insertCalendarCase,
  insertDetectedEvent,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  insertProfile,
  insertSheetEvent,
  insertSheetSection,
  insertTrackedCase,
  insertTrackedGameResult,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { runAfterStatsUpdate } from './results';
import { required } from './stored-values';

import type { Database } from '@/lib/db';
import type { StatsSourceAccess } from '@/lib/stats-source';
import type { LeaguePlayer } from '@/lib/testing';

// Every job reads the shared fake statistics source.
vi.mock(import('@/lib/stats-source'), async (importOriginal) => {
  const original = await importOriginal();
  const access = (): StatsSourceAccess => ({ ok: true, source: original.fakeStatsSource() });
  return { ...original, statsSource: vi.fn(access) };
});

// 1 July 2025 at noon UTC, after the season of the cases: the clock of the tests.
const T = toEpochMs(Date.UTC(2025, 6, 1, 12));
const HOUR_MS = 3_600_000;
const IN_AN_HOUR = toEpochMs(T + HOUR_MS);
// When the recalculation computed the cases, then when it computed them again.
const COMPUTED_AT = new Date(T - 2 * HOUR_MS);
const RECOMPUTED_AT = new Date(T - HOUR_MS);
const SEASON = '2024-25';
// The rank of a player's seventh game of the season, that of the birthday cases.
const SEVENTH = 6;
const PASS = '0b7e2a51-3c4d-4e5f-8a9b-0c1d2e3f4a51';
const NEXT_PASS = '0b7e2a51-3c4d-4e5f-8a9b-0c1d2e3f4a52';
// A measured case: a final gap of 0.5, above the category threshold of 0.25.
const MEASURED = {
  status: 'measured',
  statusReason: null,
  measuredMinutes: 31.5,
  performanceIndex: 14,
  baselineSeason: SEASON,
  baselinePhase: 'regular_season',
  baselineGameCount: 9,
  baselineMean: 12.4,
  baselineStandardDeviation: 3.1,
  baselineStatus: 'final',
  baselineIsPartial: false,
  normalizedGap: 0.5,
  gapStatus: 'final',
  computedAt: COMPUTED_AT,
} as const;
const FROZEN = {
  forecastState: 'frozen',
  forecastSource: 'player_profile',
  forecastLevel: 'possible',
  forecastDirection: 'increase',
  announcedMeanGap: 0.85,
  forecastCaseCount: 7,
  forecastProfileConfidence: 'medium',
  forecastFrozenAt: new Date(T),
} as const;
const DISMISSED = {
  detectedStatus: 'dismissed',
  dismissalReason: 'not_an_event',
  dismissedAt: new Date(T),
} as const;
const NO_FORECAST = {
  forecastState: 'none',
  forecastSource: 'none',
  forecastFrozenAt: new Date(T),
} as const;

type CaseColumns = Partial<typeof cases.$inferInsert>;

/** The player's games with a line, in order. */
async function playedBy(db: Database, playerId: string) {
  return db
    .select({ id: games.id, start: games.scheduledStartAt })
    .from(boxScores)
    .innerJoin(games, eq(games.id, boxScores.gameId))
    .where(eq(boxScores.playerId, playerId))
    .orderBy(asc(games.scheduledStartAt));
}

/**
 * A database of the test's own at the clock, with the media storm, the season, the first
 * invented player and his lines, and, written first, an untracked case of the second and a
 * tracked case of his with three results, so that no case's, tracked case's or result's
 * identifier is another's; a writer of the first player's tracked cases, each measured at
 * his next game, with its detected event and a frozen forecast unless said otherwise.
 */
async function world() {
  onTestFinished(installFakeClock(fixedClock(T)));
  const created = await createTestDatabase();
  onTestFinished(created.close);
  const { db } = created;
  await insertEventType(db);
  await insertLeagueSeason(db, SEASON);
  const { id: playerId } = await insertPlayer(db, { source: 'p01' });
  await insertBoxScores(db, { playerId, source: 'p01', season: SEASON });
  const other = await insertPlayer(db, { source: 'p02' });
  await insertAwaitingCase(db, { playerId: other.id, overrides: { origin: 'historical' } });
  const earlier = await insertAwaitingCase(db, { playerId: other.id });
  const { id: earlierTracked } = await insertTrackedCase(db, { caseId: earlier.id });
  const earlierResult = { trackedCaseId: earlierTracked };
  await insertTrackedGameResult(db, earlierResult);
  await insertTrackedGameResult(db, earlierResult);
  await insertTrackedGameResult(db, earlierResult);
  const played = await playedBy(db, playerId);
  let used = 0;
  const tracked = async (
    row: CaseColumns = {},
    forecast: Partial<typeof trackedCases.$inferInsert> = FROZEN,
  ) => {
    const game = required(played[used]);
    used += 1;
    const overrides = { ...MEASURED, measuredGameId: game.id, ...row };
    const { id: caseId } = await insertAwaitingCase(db, { playerId, overrides });
    const event = await insertDetectedEvent(db, { playerId, overrides: { caseId } });
    const { id } = await insertTrackedCase(db, { caseId, overrides: forecast });
    return { id, caseId, eventId: event.id };
  };
  return { db, playerId, tracked };
}

/** One call of the step, for the pass given, with an hour left unless `endsAt` says otherwise. */
const run = async (db: Database, passId = PASS, endsAt = IN_AN_HOUR) =>
  runAfterStatsUpdate(db, { passId, endsAt });

/** The tracked case's results, in the order written. */
async function resultsOf(db: Database, trackedCaseId: number) {
  return db
    .select()
    .from(trackedGameResults)
    .where(eq(trackedGameResults.trackedCaseId, trackedCaseId))
    .orderBy(asc(trackedGameResults.id));
}

/** The facts of a result ready, in the order written. */
async function factsOf(db: Database) {
  return db
    .select({ subject: outboxFacts.lot2SubjectId, passId: outboxFacts.passId })
    .from(outboxFacts)
    .where(eq(outboxFacts.kind, 'tracked_result_ready'))
    .orderBy(asc(outboxFacts.id));
}

/** The tracked case's stored category and the entries of its history, in the order written. */
async function categoriesOf(db: Database, trackedCaseId: number) {
  const [row] = await db.select().from(trackedCases).where(eq(trackedCases.id, trackedCaseId));
  const entries = await db
    .select({
      changedAt: caseCategoryChanges.changedAt,
      category: caseCategoryChanges.category,
      normalizedGap: caseCategoryChanges.normalizedGap,
      gapStatus: caseCategoryChanges.gapStatus,
    })
    .from(caseCategoryChanges)
    .where(eq(caseCategoryChanges.trackedCaseId, trackedCaseId))
    .orderBy(asc(caseCategoryChanges.id));
  return { category: required(row).category, entries };
}

/** A sheet of the player holding the events given, in one section. */
async function sheetWith(db: Database, playerId: string, eventIds: readonly number[]) {
  const sheet = await insertAlertSheet(db, { playerId, overrides: { producedAt: COMPUTED_AT } });
  const section = await insertSheetSection(db, { alertSheetId: sheet.id });
  for (const playerEventId of eventIds) {
    await insertSheetEvent(db, { sectionId: section.id, playerEventId });
  }
  return sheet.id;
}

/** The status of every sheet, in the order of their numbers. */
async function sheetStatuses(db: Database) {
  return db
    .select({ id: alertSheets.id, status: alertSheets.status })
    .from(alertSheets)
    .orderBy(asc(alertSheets.id));
}

/** Rewrites the case as a later recalculation computed it. */
async function recompute(db: Database, caseId: number, values: CaseColumns): Promise<void> {
  await db
    .update(cases)
    .set({ ...values, computedAt: RECOMPUTED_AT })
    .where(eq(cases.id, caseId));
}

describe('the step after a statistics run', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[SUI-19] [SUI-21] [CL-SUI-09] gives a case that left awaiting its game its category, its final result and one fact of the pass, once', async () => {
    const { db, playerId, tracked } = await world();
    const written = await tracked();
    await insertProfile(db, { playerId });

    const progress = await run(db);
    const [result] = await resultsOf(db, written.id);
    const again = await run(db, NEXT_PASS);

    // The case, its tracked case and its result have three identifiers.
    const identifiers = new Set([written.caseId, written.id, result?.id]).size;
    expect([progress, again, identifiers]).toStrictEqual([
      { kind: 'done', categoryChanges: 1, results: 1 },
      { kind: 'done', categoryChanges: 0, results: 0 },
      3,
    ]);
    await expect(categoriesOf(db, written.id)).resolves.toStrictEqual({
      category: 'confirmed',
      entries: [
        { changedAt: COMPUTED_AT, category: 'confirmed', normalizedGap: 0.5, gapStatus: 'final' },
      ],
    });
    expect(result).toMatchObject({
      kind: 'final',
      transmittedAt: new Date(T),
      content: {
        kind: 'final',
        caseId: written.caseId,
        playerEventIds: [written.eventId],
        category: 'confirmed',
        noBacktestYet: true,
      },
    });
    await expect(factsOf(db)).resolves.toStrictEqual([{ subject: result?.id, passId: PASS }]);
    await expect(resultsOf(db, written.id)).resolves.toHaveLength(1);
  });

  it('[CL-SUI-17] stores the result of a case that announces none, without its fact', async () => {
    const { db, playerId, tracked } = await world();
    const silent = await tracked({}, { ...FROZEN, announcesResult: false });
    const told = await tracked();
    await insertProfile(db, { playerId });

    const progress = await run(db);
    const [result] = await resultsOf(db, told.id);

    expect(progress).toStrictEqual({ kind: 'done', categoryChanges: 2, results: 2 });
    await expect(resultsOf(db, silent.id)).resolves.toHaveLength(1);
    await expect(factsOf(db)).resolves.toStrictEqual([{ subject: result?.id, passId: PASS }]);
  });

  it('[SUI-15] [SUI-21] [CA-SUI-20] makes neutral a case whose provisional gap falls from +0.30 to +0.20, with an entry of its history and nothing sent', async () => {
    const { db, playerId, tracked } = await world();
    const gapStatus = 'provisional';
    const provisional = { baselineStatus: gapStatus, gapStatus } as const;
    const written = await tracked({ ...provisional, normalizedGap: 0.3 });
    await insertProfile(db, { playerId });
    await run(db);
    await recompute(db, written.caseId, { normalizedGap: 0.2 });

    const progress = await run(db, NEXT_PASS);

    expect(progress).toStrictEqual({ kind: 'done', categoryChanges: 1, results: 0 });
    await expect(categoriesOf(db, written.id)).resolves.toStrictEqual({
      category: 'neutral',
      entries: [
        { changedAt: COMPUTED_AT, category: 'confirmed', normalizedGap: 0.3, gapStatus },
        { changedAt: RECOMPUTED_AT, category: 'neutral', normalizedGap: 0.2, gapStatus },
      ],
    });
    await expect(resultsOf(db, written.id)).resolves.toHaveLength(1);
    await expect(factsOf(db)).resolves.toHaveLength(1);
  });

  it('[SUI-10] [SUI-21] [CL-SUI-03] gives a case its category from a late forecast, with an entry and no second result', async () => {
    const { db, playerId, tracked } = await world();
    const written = await tracked({}, NO_FORECAST);
    await insertProfile(db, { playerId });
    const first = await run(db);
    await db
      .update(trackedCases)
      .set({ ...FROZEN, forecastState: 'late' })
      .where(eq(trackedCases.id, written.id));

    const progress = await run(db, NEXT_PASS);

    expect(first).toStrictEqual({ kind: 'done', categoryChanges: 1, results: 1 });
    expect(progress).toStrictEqual({ kind: 'done', categoryChanges: 1, results: 0 });
    const { category, entries } = await categoriesOf(db, written.id);
    expect([category, entries.map((entry) => entry.category)]).toStrictEqual([
      'confirmed',
      ['no_forecast', 'confirmed'],
    ]);
    await expect(resultsOf(db, written.id)).resolves.toHaveLength(1);
    await expect(factsOf(db)).resolves.toHaveLength(1);
  });

  it('[SUI-20] [CA-SUI-21] [CL-SUI-09] transmits an indicative result while the baseline builds, then the final one with no second fact', async () => {
    const { db, playerId, tracked } = await world();
    const building = {
      status: 'awaiting_game',
      statusReason: 'baseline_building',
      baselineStatus: 'building',
      normalizedGap: null,
      gapStatus: null,
    } as const;
    const written = await tracked(building);
    await insertProfile(db, { playerId });

    const indicative = await run(db);
    const again = await run(db);
    await recompute(db, written.caseId, MEASURED);
    const final = await run(db, NEXT_PASS);

    expect([indicative, again, final]).toStrictEqual([
      { kind: 'done', categoryChanges: 0, results: 1 },
      { kind: 'done', categoryChanges: 0, results: 0 },
      { kind: 'done', categoryChanges: 1, results: 1 },
    ]);
    const results = await resultsOf(db, written.id);
    expect(results.map(({ kind, content }) => [kind, content])).toStrictEqual([
      ['indicative', expect.objectContaining({ kind: 'indicative', caseStatus: 'awaiting_game' })],
      ['final', expect.objectContaining({ kind: 'final', caseStatus: 'measured' })],
    ]);
    await expect(factsOf(db)).resolves.toStrictEqual([{ subject: results[0]?.id, passId: PASS }]);
    const { entries } = await categoriesOf(db, written.id);
    expect(entries.map(({ category }) => category)).toStrictEqual(['confirmed']);
  });

  it('[SUI-19] [CL-DET-15] [CL-VUE-03] transmits nothing for a case whose events are all dismissed until one is reinstated', async () => {
    const { db, playerId, tracked } = await world();
    const written = await tracked();
    await db.update(events).set(DISMISSED).where(eq(events.id, written.eventId));
    await insertProfile(db, { playerId });

    const first = await run(db);
    const before = await resultsOf(db, written.id);
    const factsBefore = await factsOf(db);
    const reinstated = {
      detectedStatus: 'detected',
      dismissalReason: null,
      dismissedAt: null,
    } as const;
    await db.update(events).set(reinstated).where(eq(events.id, written.eventId));
    const progress = await run(db, NEXT_PASS);
    const [result] = await resultsOf(db, written.id);

    expect([first, before, factsBefore]).toStrictEqual([
      { kind: 'done', categoryChanges: 1, results: 0 },
      [],
      [],
    ]);
    expect(progress).toStrictEqual({ kind: 'done', categoryChanges: 0, results: 1 });
    await expect(factsOf(db)).resolves.toStrictEqual([{ subject: result?.id, passId: NEXT_PASS }]);
    await expect(categoriesOf(db, written.id)).resolves.toHaveProperty('entries', [
      expect.anything(),
    ]);
  });

  it('[SUI-19] [ALE-26] [CL-SUI-22] closes the sheet of a case that left awaiting its game, and not that of a case left to a later run', async () => {
    const { db, playerId, tracked } = await world();
    const written = await tracked();
    const closing = await sheetWith(db, playerId, [written.eventId]);
    // A case measured whose forecast is not frozen yet: the step leaves it to a later run.
    const waiting = await tracked({}, {});
    const other = await sheetWith(db, playerId, [waiting.eventId]);
    await insertProfile(db, { playerId });

    await run(db);

    await expect(sheetStatuses(db)).resolves.toStrictEqual([
      { id: closing, status: 'closed' },
      { id: other, status: 'open' },
    ]);
  });

  it('[ALE-26] [CL-SUI-22] closes a shared sheet once its last case leaves awaiting its game, its events dismissed, at a run where its cases are due nothing but their sheets', async () => {
    const { db, playerId, tracked } = await world();
    const statisticsPending = {
      status: 'awaiting_game',
      statusReason: 'statistics_pending',
      baselineStatus: 'building',
      normalizedGap: null,
      gapStatus: null,
    } as const;
    const first = await tracked();
    const last = await tracked(statisticsPending);
    const shared = await sheetWith(db, playerId, [first.eventId, last.eventId]);
    await insertProfile(db, { playerId });
    await run(db);
    const before = await sheetStatuses(db);
    await db.update(events).set(DISMISSED).where(eq(events.id, last.eventId));
    // Not measurable at its game, it gets no category, and no result with its event dismissed.
    const unavailable = {
      status: 'not_measurable',
      statusReason: 'box_score_unavailable',
    } as const;
    await recompute(db, last.caseId, {
      ...unavailable,
      baselineStatus: null,
      performanceIndex: null,
    });

    const progress = await run(db, NEXT_PASS);

    expect(before).toStrictEqual([{ id: shared, status: 'open' }]);
    expect(progress).toStrictEqual({ kind: 'done', categoryChanges: 0, results: 0 });
    await expect(sheetStatuses(db)).resolves.toStrictEqual([{ id: shared, status: 'closed' }]);
  });

  it('[SUI-19] stops at the end of its budget and leaves the cases to the next call', async () => {
    const { db, playerId, tracked } = await world();
    const written = await tracked();
    await insertProfile(db, { playerId });

    const cut = await run(db, PASS, T);
    const before = await categoriesOf(db, written.id);
    const progress = await run(db);

    expect(cut).toStrictEqual({ kind: 'more', categoryChanges: 0, results: 0 });
    expect(before).toStrictEqual({ category: null, entries: [] });
    expect(progress).toStrictEqual({ kind: 'done', categoryChanges: 1, results: 1 });
  });

  it('[SUI-19] keeps the result of a case for the run after the recalculation that stores its profile', async () => {
    const { db, playerId, tracked } = await world();
    const written = await tracked();
    await sheetWith(db, playerId, [written.eventId]);

    const first = await run(db);
    const held = await sheetStatuses(db);
    await insertProfile(db, { playerId });
    const second = await run(db);

    expect([first, second]).toStrictEqual([
      { kind: 'done', categoryChanges: 1, results: 0 },
      { kind: 'done', categoryChanges: 0, results: 1 },
    ]);
    await expect(resultsOf(db, written.id)).resolves.toHaveLength(1);
    await expect(categoriesOf(db, written.id)).resolves.toHaveProperty('entries', [
      expect.anything(),
    ]);
    const closed = await sheetStatuses(db);
    expect([held, closed].map((sheets) => sheets.map(({ status }) => status))).toStrictEqual([
      ['open'],
      ['closed'],
    ]);
  });
});

/**
 * A database at the clock where the recalculation of a statistics run measured the first
 * invented player's birthday case of origin `origin` at his seventh game, recorded an hour
 * after its tip-off, tracked with no forecast frozen when the origin is tracked; the second
 * invented player's birthday case, of origin historical, written first, so that no case's
 * identifier is its tracked case's.
 */
async function measuredBirthday(origin: 'tracked' | 'historical') {
  onTestFinished(installFakeClock(fixedClock(T)));
  const created = await createTestDatabase();
  onTestFinished(created.close);
  const { db } = created;
  await insertLeagueSeason(db, SEASON);
  const birthday = async (source: LeaguePlayer) => {
    const { id: playerId } = await insertPlayer(db, { source });
    await insertBoxScores(db, { playerId, source, season: SEASON });
    const played = await playedBy(db, playerId);
    const game = required(played[SEVENTH]);
    const createdAt = toEpochMs(game.start.getTime() + HOUR_MS);
    const written = await insertCalendarCase(db, { playerId, derivedGameId: game.id, createdAt });
    return { playerId, gameId: game.id, caseId: written.case.id };
  };
  const other = await birthday('p02');
  await db.update(cases).set({ origin: 'historical' }).where(eq(cases.id, other.caseId));
  const subject = await birthday('p01');
  await db.update(cases).set({ origin }).where(eq(cases.id, subject.caseId));
  const tracked =
    origin === 'tracked'
      ? await insertTrackedCase(db, { caseId: subject.caseId, overrides: NO_FORECAST })
      : null;
  const scope = {
    kind: 'statistics_update',
    playerIds: [subject.playerId, other.playerId],
    gameIds: [subject.gameId, other.gameId],
  } as const;
  await db.transaction(async (tx) => requestRecalculation(tx, scope, 'new_cases'));
  const ctx = { db, budget: { endsAt: IN_AN_HOUR } };
  let progress = await processRecalculationJobs(ctx, []);
  while (progress.ok && progress.value.kind === 'more') {
    progress = await processRecalculationJobs(ctx, []);
  }
  expect(progress).toStrictEqual({ ok: true, value: { kind: 'done' } });
  const [row] = await db.select().from(cases).where(eq(cases.id, subject.caseId));
  const criteria = await db
    .select({ criterion: caseTriggeredCriteria.criterion })
    .from(caseTriggeredCriteria)
    .where(eq(caseTriggeredCriteria.caseId, subject.caseId));
  return { db, ...subject, tracked, row: required(row), criteria };
}

describe('the step after a real statistics run', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[SUI-14] [SEN-35] [SUI-19] counts a tracked case recorded after tip-off without a forecast in the profile and the trend, and transmits it', async () => {
    const { db, playerId, caseId, tracked } = await measuredBirthday('tracked');
    const trackedId = required(tracked).id;
    const [profile] = await db
      .select({
        validCount: sensitivityProfiles.validCount,
        tracked: sensitivityProfiles.trackedValidCount,
      })
      .from(sensitivityProfiles)
      .where(
        and(
          eq(sensitivityProfiles.playerId, playerId),
          eq(sensitivityProfiles.eventTypeId, BIRTHDAY),
          eq(sensitivityProfiles.view, 'all_cases'),
        ),
      );
    const [trend] = await db
      .select({ validCount: generalTrends.validCount, tracked: generalTrends.trackedValidCount })
      .from(generalTrends)
      .where(and(eq(generalTrends.eventTypeId, BIRTHDAY), eq(generalTrends.view, 'all_cases')));

    const progress = await run(db);
    const [result] = await resultsOf(db, trackedId);

    expect(profile).toStrictEqual({ validCount: 1, tracked: 1 });
    expect(trend).toStrictEqual({ validCount: 2, tracked: 1 });
    expect(progress).toStrictEqual({ kind: 'done', categoryChanges: 1, results: 1 });
    await expect(categoriesOf(db, trackedId)).resolves.toMatchObject({ category: 'no_forecast' });
    expect(result?.content).toMatchObject({
      kind: 'final',
      caseId,
      caseStatus: 'measured',
      forecast: null,
      category: 'no_forecast',
      recordedAfterTipOff: true,
      lateForecast: false,
      noBacktestYet: false,
      profile: { validCount: 1 },
    });
  });

  it('[SUI-13] measures a tracked case as a historical case with the same inputs', async () => {
    const tracked = await measuredBirthday('tracked');
    const historical = await measuredBirthday('historical');
    // Both databases hold the same rows but for the origin of the case.
    const measurement = ({ row, criteria }: typeof tracked) => ({
      ...row,
      origin: 'either',
      criteria,
    });

    expect(tracked.row.status).toBe('measured');
    expect(tracked.row.origin).toBe('tracked');
    expect(measurement(tracked)).toStrictEqual(measurement(historical));
  });
});
