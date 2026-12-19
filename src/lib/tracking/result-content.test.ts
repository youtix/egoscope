import { and, asc, eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished } from 'vitest';

import {
  boxScores,
  cases,
  caseTriggeredCriteria,
  createTestDatabase,
  events,
  games,
  trackedCases,
  verdictHistoryEntries,
} from '@/lib/db';
import { seasonBaseline } from '@/lib/games';
import { paramsInForce } from '@/lib/sensitivity';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAwaitingCase,
  insertBoxScores,
  insertDetectedEvent,
  insertEventType,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertProfile,
  insertRequest,
  insertTrackedCase,
  insertValidCase,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { resultContent } from './result-content';
import { required } from './stored-values';

import type { TrackedCaseRow } from './types';
import type { Database } from '@/lib/db';
import type { CaseRow } from '@/lib/sensitivity';

// 1 July 2025 at noon UTC, after the season of the cases: the clock of the tests.
const T = toEpochMs(Date.UTC(2025, 6, 1, 12));
// 15 November 2025 at noon UTC, early in the next season, while its baselines build.
const NEXT_SEASON_AT = toEpochMs(Date.UTC(2025, 10, 15, 12));
const SEASON = '2024-25';
const NEXT_SEASON = '2025-26';
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
// A recalculation measures a case once its game is over: four hours after its start.
const MEASURED_AFTER_MS = 4 * HOUR_MS;
const PRESS_CONFERENCE = 'press-conference';
// A measured case: a final gap of 0.5 against a final baseline of 12.4, deviation 3.1.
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
} as const;
// A frozen forecast of a possible increase, from the player's profile.
const FROZEN = {
  forecastState: 'frozen',
  forecastSource: 'player_profile',
  forecastLevel: 'possible',
  forecastDirection: 'increase',
  announcedMeanGap: 0.85,
  forecastCaseCount: 7,
  forecastProfileConfidence: 'medium',
} as const;
const NO_FORECAST = {
  forecastState: 'none',
  forecastSource: 'none',
  forecastLevel: null,
  forecastDirection: null,
  announcedMeanGap: null,
  forecastCaseCount: null,
  forecastProfileConfidence: null,
} as const;
const POSSIBLE_INCREASE = {
  level: 'possible',
  direction: 'increase',
  confidence: 'medium',
} as const;

type Game = Readonly<{ id: number; start: number }>;
type Written = Readonly<{ caseId: number; trackedId: number; eventId: number }>;
type Verdict = Readonly<{
  level: 'inconclusive' | 'possible' | 'probable';
  direction: 'increase' | 'decrease' | null;
  confidence: 'low' | 'medium' | 'high';
}>;

/**
 * A database of the test's own at `at`, with the media storm, the seasons given, the first
 * invented player and his lines of the first season, and an untracked case of the second
 * written first, so that no case's identifier is its tracked case's; his games with a line,
 * in order.
 */
async function world(at = T, seasons: readonly string[] = [SEASON]) {
  onTestFinished(installFakeClock(fixedClock(at)));
  const created = await createTestDatabase();
  onTestFinished(created.close);
  const { db } = created;
  await insertEventType(db);
  for (const season of seasons) {
    await insertLeagueSeason(db, season);
  }
  const { id: playerId } = await insertPlayer(db, { source: 'p01' });
  await insertBoxScores(db, { playerId, source: 'p01', season: SEASON });
  const other = await insertPlayer(db, { source: 'p02' });
  const untracked = await insertAwaitingCase(db, {
    playerId: other.id,
    overrides: { origin: 'historical' },
  });
  const rows = await db
    .select({ id: games.id, start: games.scheduledStartAt })
    .from(boxScores)
    .innerJoin(games, eq(games.id, boxScores.gameId))
    .where(eq(boxScores.playerId, playerId))
    .orderBy(asc(games.scheduledStartAt));
  const played: readonly Game[] = rows.map(({ id, start }) => ({ id, start: start.getTime() }));
  return { db, playerId, played, untrackedId: untracked.id };
}

/** The columns of a case measured at `game` as `MEASURED` says. */
function measuredAt(game: Game) {
  return { ...MEASURED, measuredGameId: game.id };
}

/**
 * A tracked case of the player created at `createdAt` with its detected event, its
 * measurement `row` (measured at `game` by default), computed by a recalculation once `game`
 * is over, its forecast columns `tracked` (frozen at the game's start by default).
 */
async function trackedAt(
  db: Database,
  playerId: string,
  spec: Readonly<{
    game: Game;
    createdAt: number;
    row?: Partial<typeof cases.$inferInsert>;
    tracked?: Partial<typeof trackedCases.$inferInsert>;
  }>,
): Promise<Written> {
  const created = new Date(spec.createdAt);
  const computedAt = new Date(spec.game.start + MEASURED_AFTER_MS);
  const at = { createdAt: created, referenceInstantAt: created, computedAt };
  const measurement = spec.row ?? measuredAt(spec.game);
  const row = await insertAwaitingCase(db, { playerId, overrides: { ...measurement, ...at } });
  const event = await insertDetectedEvent(db, {
    playerId,
    overrides: { caseId: row.id, referenceAt: created, createdAt: created },
  });
  const forecast = spec.tracked ?? { ...FROZEN, forecastFrozenAt: new Date(spec.game.start) };
  const tracked = await insertTrackedCase(db, { caseId: row.id, overrides: forecast });
  return { caseId: row.id, trackedId: tracked.id, eventId: event.id };
}

/** The content of the case's result as stored now, of the kind and category given. */
async function contentOf(
  db: Database,
  written: Written,
  options: Readonly<{ kind?: 'final' | 'indicative'; isCalendarType?: boolean }> = {},
) {
  const [row] = await db.select().from(cases).where(eq(cases.id, written.caseId));
  const [tracked] = await db
    .select()
    .from(trackedCases)
    .where(eq(trackedCases.id, written.trackedId));
  const source = {
    kind: options.kind ?? 'final',
    row: required<CaseRow>(row),
    tracked: required<TrackedCaseRow>(tracked),
    category: 'confirmed',
    isCalendarType: options.isCalendarType ?? false,
    params: await paramsInForce(db),
  } as const;
  return db.transaction(async (tx) => resultContent(tx, source));
}

/** Writes a change of the profile's verdict history at `at`, from `from` to `to`. */
async function historyEntry(
  db: Database,
  change: Readonly<{ profileId: number; at: number; from: Verdict; to: Verdict }>,
): Promise<void> {
  const { from, to } = change;
  await db.insert(verdictHistoryEntries).values({
    sensitivityProfileId: change.profileId,
    changedAt: new Date(change.at),
    oldVerdictLevel: from.level,
    oldVerdictDirection: from.direction,
    oldProfileConfidence: from.confidence,
    newVerdictLevel: to.level,
    newVerdictDirection: to.direction,
    newProfileConfidence: to.confidence,
    cause: 'new_cases',
  });
}

describe('the content of a tracked-game result', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[SUI-19] [CL-TEL-16] gives the case, its player, events and type, its measurement, baseline, gap, frozen forecast and category, and its profile after it', async () => {
    const { db, playerId, played } = await world();
    const valid = await insertValidCase(db, { playerId, measuredGameId: required(played[2]).id });
    await insertDetectedEvent(db, { playerId, overrides: { caseId: valid.id } });
    const game = required(played[6]);
    const written = await trackedAt(db, playerId, { game, createdAt: game.start - DAY_MS });
    const profile = await insertProfile(db, { playerId });
    // His profile of another type, which the result does not show.
    await insertEventType(db, { id: PRESS_CONFERENCE, name: PRESS_CONFERENCE });
    await insertProfile(db, { playerId, eventTypeId: PRESS_CONFERENCE });

    const content = await contentOf(db, written);

    expect(profile.validCount).toBe(2);
    expect(written.caseId).not.toBe(written.trackedId);
    expect(content).toStrictEqual({
      kind: 'final',
      caseId: written.caseId,
      playerId,
      playerEventIds: [written.eventId],
      eventTypeId: MEDIA_STORM,
      measuredGameId: game.id,
      minutes: 31.5,
      performanceIndex: 14,
      baseline: { mean: 12.4, deviation: 3.1, status: 'final' },
      normalizedGap: 0.5,
      gapStatus: 'final',
      indicativeComparison: null,
      caseStatus: 'measured',
      statusReason: null,
      forecast: {
        source: 'player_profile',
        level: 'possible',
        direction: 'increase',
        announcedMeanGap: 0.85,
        caseCount: 7,
      },
      category: 'confirmed',
      recordedAfterTipOff: false,
      lateForecast: false,
      profile: {
        validCount: 2,
        meanGap: profile.meanGap,
        rangeLow: profile.rangeLow,
        rangeHigh: profile.rangeHigh,
        verdictLevel: profile.verdictLevel,
        direction: profile.verdictDirection,
        profileConfidence: profile.profileConfidence,
        verdictChanged: false,
      },
      noBacktestYet: true,
    });
    expect(new Set([profile.meanGap, profile.rangeLow, profile.rangeHigh, 0.5]).size).toBe(4);
  });

  it('[SUI-19] [SUI-06] [SUI-10] marks a case recorded after tip-off with a late forecast', async () => {
    const { db, playerId, played } = await world();
    const game = required(played[6]);
    const late = { ...FROZEN, forecastState: 'late', forecastFrozenAt: new Date(T) } as const;
    const written = await trackedAt(db, playerId, {
      game,
      createdAt: game.start + HOUR_MS,
      tracked: late,
    });
    await insertProfile(db, { playerId });

    const content = await contentOf(db, written);

    expect(content).toMatchObject({ recordedAfterTipOff: true, lateForecast: true });
    expect(content?.forecast).toStrictEqual({
      source: 'player_profile',
      level: 'possible',
      direction: 'increase',
      announcedMeanGap: 0.85,
      caseCount: 7,
    });
  });

  it('[SUI-19] gives no forecast for a case frozen without one', async () => {
    const { db, playerId, played } = await world();
    const game = required(played[6]);
    const createdAt = game.start - DAY_MS;
    const none = { ...NO_FORECAST, forecastFrozenAt: new Date(game.start) };
    const written = await trackedAt(db, playerId, { game, createdAt, tracked: none });
    await insertProfile(db, { playerId });

    const content = await contentOf(db, written);

    expect(content).toMatchObject({ forecast: null, lateForecast: false });
  });

  it('[SUI-18] [CA-SUI-11] [SUI-19] measures on the game he plays three days after the expected one he missed, recorded in time, its start dating the verdict before', async () => {
    const { db, playerId, played } = await world();
    const at = played.findIndex(
      (game, i) => (played[i + 1]?.start ?? 0) - game.start === 3 * DAY_MS,
    );
    const [missed, next] = [required(played[at]), required(played[at + 1])];
    await db
      .delete(boxScores)
      .where(and(eq(boxScores.playerId, playerId), eq(boxScores.gameId, missed.id)));
    const createdAt = missed.start - DAY_MS;
    const written = await trackedAt(db, playerId, { game: next, createdAt });
    const profile = await insertProfile(db, { playerId });
    const current = {
      level: profile.verdictLevel,
      direction: profile.verdictDirection,
      confidence: profile.profileConfidence,
    };
    // A change of his verdict after the missed game started, then one after the game measured.
    const change = { profileId: profile.id, from: POSSIBLE_INCREASE, to: current };
    await historyEntry(db, { ...change, at: missed.start + HOUR_MS });

    const content = await contentOf(db, written);
    await historyEntry(db, { ...change, at: next.start + HOUR_MS });
    const changed = await contentOf(db, written);

    expect(content).toMatchObject({
      measuredGameId: next.id,
      caseStatus: 'measured',
      recordedAfterTipOff: false,
      profile: { verdictChanged: false },
    });
    expect(changed?.profile.verdictChanged).toBe(true);
  });

  it('[SUI-18] [CA-SUI-11] [SUI-19] gives the reason of a case with no game within the window, in place of its measurement', async () => {
    const { db, playerId, played } = await world();
    const game = required(played[6]);
    const gameless = { status: 'not_measurable', statusReason: 'no_game_within_window' } as const;
    const createdAt = game.start - DAY_MS;
    const written = await trackedAt(db, playerId, { game, createdAt, row: gameless, tracked: {} });
    const profile = await insertProfile(db, { playerId });
    // A change of his verdict after the case was recorded, which a case without a game never shows.
    const inconclusive = { level: 'inconclusive', direction: null, confidence: 'low' } as const;
    const change = { profileId: profile.id, at: game.start + HOUR_MS, to: inconclusive };
    await historyEntry(db, { ...change, from: POSSIBLE_INCREASE });

    const content = await contentOf(db, written);

    expect(content).toMatchObject({
      measuredGameId: null,
      minutes: null,
      performanceIndex: null,
      baseline: null,
      normalizedGap: null,
      gapStatus: null,
      caseStatus: 'not_measurable',
      statusReason: 'no_game_within_window',
      forecast: null,
      lateForecast: false,
      recordedAfterTipOff: false,
      profile: { verdictChanged: false },
    });
  });

  it('[SUI-19] gives the criteria that excluded a case, each once and in their order, as its reason', async () => {
    const { db, playerId, played, untrackedId } = await world();
    const game = required(played[6]);
    const excluded = { ...measuredAt(game), status: 'excluded' } as const;
    const createdAt = game.start - DAY_MS;
    const written = await trackedAt(db, playerId, { game, createdAt, row: excluded });
    const criteria = [
      { caseId: written.caseId, criterion: 'unusual_stakes', condition: 'flagged' },
      { caseId: written.caseId, criterion: 'injury_return', condition: 'flagged' },
      { caseId: untrackedId, criterion: 'manual', condition: null },
      { caseId: written.caseId, criterion: 'injury_return', condition: 'calculated' },
      { caseId: written.caseId, criterion: 'playing_time_too_low', condition: null },
    ] as const;
    await db
      .insert(caseTriggeredCriteria)
      .values(criteria.map((row) => ({ ...row, triggeringValues: {} })));
    await insertProfile(db, { playerId });

    const content = await contentOf(db, written);

    expect(content).toMatchObject({
      caseStatus: 'excluded',
      statusReason: ['playing_time_too_low', 'injury_return', 'unusual_stakes'],
    });
  });

  it('[SUI-19] [CL-VUE-03] [CL-DET-15] names the case’s events not dismissed, the earliest recorded first', async () => {
    const { db, playerId, played } = await world();
    const game = required(played[6]);
    const createdAt = game.start - DAY_MS;
    const written = await trackedAt(db, playerId, { game, createdAt });
    const onCase = async (hours: number, overrides = {}) => {
      const at = new Date(createdAt + hours * HOUR_MS);
      const event = await insertDetectedEvent(db, {
        playerId,
        overrides: { caseId: written.caseId, createdAt: at, ...overrides },
      });
      return event.id;
    };
    const later = await onCase(2);
    const sameAsFirst = await onCase(0);
    await onCase(1, {
      detectedStatus: 'dismissed',
      dismissalReason: 'not_an_event',
      dismissedAt: new Date(T),
    });
    await insertDetectedEvent(db, { playerId, overrides: { createdAt: new Date(createdAt) } });
    // Moved off the case and back, as a regrouping can, so that the table stores the first
    // event after the one recorded with it.
    for (const caseId of [null, written.caseId]) {
      await db.update(events).set({ caseId }).where(eq(events.id, written.eventId));
    }
    await insertProfile(db, { playerId });

    const content = await contentOf(db, written);

    expect(content?.playerEventIds).toStrictEqual([written.eventId, sameAsFirst, later]);
  });

  it('[TEL-13] [CL-TEL-21] says no backtest yet only for a researched type of a player with no import of his', async () => {
    const { db, playerId, played } = await world();
    const game = required(played[6]);
    const written = await trackedAt(db, playerId, { game, createdAt: game.start - DAY_MS });
    await insertProfile(db, { playerId });
    const other = await insertPlayer(db, { source: 'p03' });
    await insertImport(db, { request: await insertRequest(db, { playerId: other.id }) });
    const before = await contentOf(db, written);
    const calendar = await contentOf(db, written, { isCalendarType: true });
    await insertImport(db, { request: await insertRequest(db, { playerId }) });

    const after = await contentOf(db, written);

    expect([before?.noBacktestYet, calendar?.noBacktestYet, after?.noBacktestYet]).toStrictEqual([
      true,
      false,
      false,
    ]);
  });

  it('[SUI-19] gives no content while the player’s profile of the type is not stored', async () => {
    const { db, playerId, played } = await world();
    const game = required(played[6]);
    const written = await trackedAt(db, playerId, { game, createdAt: game.start - DAY_MS });
    await insertEventType(db, { id: PRESS_CONFERENCE, name: PRESS_CONFERENCE });
    await insertProfile(db, { playerId, eventTypeId: PRESS_CONFERENCE });

    await expect(contentOf(db, written)).resolves.toBeNull();
  });

  it('[SUI-20] [CA-SUI-21] [CL-STA-13] compares a game measured while its baseline builds with his last final regular season, as indicative', async () => {
    const { db, playerId } = await world(NEXT_SEASON_AT, [SEASON, NEXT_SEASON]);
    const [first] = await db
      .select({ id: games.id, start: games.scheduledStartAt })
      .from(games)
      .where(eq(games.season, NEXT_SEASON))
      .orderBy(asc(games.scheduledStartAt))
      .limit(1);
    const game = { id: required(first).id, start: required(first).start.getTime() };
    const building = {
      ...measuredAt(game),
      status: 'awaiting_game',
      statusReason: 'baseline_building',
      performanceIndex: 20,
      baselineSeason: NEXT_SEASON,
      baselineGameCount: 1,
      baselineMean: null,
      baselineStandardDeviation: null,
      baselineStatus: 'building',
      normalizedGap: null,
      gapStatus: null,
    } as const;
    const createdAt = game.start - DAY_MS;
    const written = await trackedAt(db, playerId, { game, createdAt, row: building });
    await insertProfile(db, { playerId });
    const params = await paramsInForce(db);
    const phase = { regularSeasonAt: NEXT_SEASON_AT };
    const last = await seasonBaseline(db, { playerId, season: SEASON, phase }, params);

    const indicative = await contentOf(db, written, { kind: 'indicative' });
    const final = await contentOf(db, written);

    expect(last.status).toBe('final');
    expect(indicative).toMatchObject({
      kind: 'indicative',
      caseStatus: 'awaiting_game',
      statusReason: 'baseline_building',
      performanceIndex: 20,
      baseline: { mean: null, deviation: null, status: 'building' },
      normalizedGap: null,
      gapStatus: null,
      indicativeComparison: (20 - Number(last.mean)) / Number(last.standardDeviation),
    });
    expect(final?.indicativeComparison).toBeNull();
  });
});
