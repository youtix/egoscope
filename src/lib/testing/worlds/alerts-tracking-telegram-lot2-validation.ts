// The validation part of the world of alerts, tracking and Telegram, Lot 2 (module map,
// testing): tracked cases measured in every part of the validation table, and the games and
// the writer of a measured tracked case that the sheets of the world share.
import { and, asc, eq, inArray, or } from 'drizzle-orm';

import { cases, games, teamSourceRefs } from '@/lib/db';
import { addDays, gameDay, localOccurrenceInstant, now, toEpochMs } from '@/lib/time';

import { insertDetectedEvent } from '../factories/events';
import { insertLeagueSeason } from '../factories/games';
import { insertPlayer } from '../factories/players';
import { insertEventType } from '../factories/taxonomy';
import {
  insertAwaitingCase,
  insertCategoryChange,
  insertForecastVersion,
  insertTrackedCase,
  insertTrackedDecision,
} from '../factories/tracking';
import { firstRow } from '../rows';

import type { EventRow } from '../factories/events';
import type { World } from '../scenarios';
import type { Database, events } from '@/lib/db';
import type { EpochMs } from '@/lib/time';
import type { ForecastVersionRow, TrackedCaseRow } from '@/lib/tracking';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
// Tonight's game, which the league's schedule does not hold: at 19:30, US Eastern, in the
// season whose final games the profiled player's sheets expect.
const CURRENT_SEASON = '2026-27';
const TONIGHT_GAME_REF = 'world-tonight';
const TIP_OFF_TIME = '19:30';
const US_EASTERN = 'America/New_York';
// A case's measurement: a final gap of 0.5 above a final baseline of nine games, of mean 12.4
// and deviation 3.1, the values that the closed sheet of the factories shows (SEN-03, SEN-09).
const GAP = 0.5;
const BASELINE_MEAN = 12.4;
const BASELINE_DEVIATION = 3.1;
const BASELINE_GAMES = 9;
// The forecasts a case may carry (SUI-08): the player's profile, a possible increase of 0.42
// over seven cases, of medium confidence; the general trend, a probable increase of 0.3 over
// twelve cases, of high confidence; and no forecast.
type ForecastColumns = Pick<
  ForecastVersionRow,
  'source' | 'level' | 'direction' | 'announcedMeanGap' | 'caseCount' | 'profileConfidence'
>;
const PROFILE_GAP = 0.42;
const PROFILE_CASES = 7;
const TREND_GAP = 0.3;
const TREND_CASES = 12;
const PROFILE_FORECAST: ForecastColumns = {
  source: 'player_profile',
  level: 'possible',
  direction: 'increase',
  announcedMeanGap: PROFILE_GAP,
  caseCount: PROFILE_CASES,
  profileConfidence: 'medium',
};
const TREND_FORECAST: ForecastColumns = {
  source: 'general_trend',
  level: 'probable',
  direction: 'increase',
  announcedMeanGap: TREND_GAP,
  caseCount: TREND_CASES,
  profileConfidence: 'high',
};
const NO_FORECAST: ForecastColumns = {
  source: 'none',
  level: null,
  direction: null,
  announcedMeanGap: null,
  caseCount: null,
  profileConfidence: null,
};

/** A final game of the invented league, with its season and its scheduled start. */
export type LeagueGame = Readonly<{ id: number; season: string; startAt: EpochMs }>;

/**
 * The final regular-season games of `season` that the team of the league `teamRef` plays,
 * the earliest first, once the season is written (STA-04): a game that a scenario schedules
 * is never among them.
 */
export async function finalTeamGames(
  db: Database,
  season: string,
  teamRef: string,
): Promise<readonly LeagueGame[]> {
  await insertLeagueSeason(db, season);
  const team = db
    .select({ id: teamSourceRefs.teamId })
    .from(teamSourceRefs)
    .where(eq(teamSourceRefs.sourceTeamRef, teamRef));
  const playsIn = or(inArray(games.homeTeamId, team), inArray(games.awayTeamId, team));
  const rows = await db
    .select({ id: games.id, start: games.scheduledStartAt })
    .from(games)
    .where(and(eq(games.season, season), eq(games.status, 'final'), playsIn))
    .orderBy(asc(games.scheduledStartAt));
  return rows.map(({ id, start }) => ({ id, season, startAt: toEpochMs(start.getTime()) }));
}

/** What `insertMeasuredTrackedCase` writes. */
export type MeasuredCasePlan = Readonly<{
  playerId: string;
  game: LeagueGame;
  /** The creation of the case, the instant its detected event became public. */
  createdAt: EpochMs;
  /** The forecast versions in force from the case's creation, an hour apart. */
  versions: readonly ForecastColumns[];
  state: 'frozen' | 'late' | 'none';
  forecast: ForecastColumns;
  frozenAt: EpochMs;
  category: NonNullable<TrackedCaseRow['category']>;
  /** The case's columns that a decision rules, an exclusion say. */
  ruled?: Partial<typeof cases.$inferInsert>;
  /** The columns of its detected event to write otherwise, a description say. */
  event?: Partial<typeof events.$inferInsert>;
}>;

/** What `insertMeasuredTrackedCase` wrote. */
export type MeasuredTrackedCase = Readonly<{ tracked: TrackedCaseRow; event: EventRow }>;

/** The measurement of a case at `game`, a final gap of 0.5 over a final baseline of its season. */
function measurementAt(game: LeagueGame) {
  return {
    status: 'measured',
    statusReason: null,
    measuredGameId: game.id,
    performanceIndex: BASELINE_MEAN + GAP * BASELINE_DEVIATION,
    baselineSeason: game.season,
    baselinePhase: 'regular_season',
    baselineGameCount: BASELINE_GAMES,
    baselineMean: BASELINE_MEAN,
    baselineStandardDeviation: BASELINE_DEVIATION,
    baselineStatus: 'final',
    baselineIsPartial: false,
    normalizedGap: GAP,
    gapStatus: 'final',
    computedAt: new Date(game.startAt + DAY_MS),
  } as const;
}

/** The tracked case's columns of its frozen forecast and its category. */
function frozenColumns(plan: MeasuredCasePlan) {
  const { forecast } = plan;
  return {
    forecastState: plan.state,
    forecastSource: forecast.source,
    forecastLevel: forecast.level,
    forecastDirection: forecast.direction,
    announcedMeanGap: forecast.announcedMeanGap,
    forecastCaseCount: forecast.caseCount,
    forecastProfileConfidence: forecast.profileConfidence,
    forecastFrozenAt: new Date(plan.frozenAt),
    category: plan.category,
  };
}

/**
 * Writes a media storm of the player detected at `createdAt` with its tracked case, measured
 * at `game` the day after it (SUI-01, SUI-06, SUI-08, SUI-21): a final gap of 0.5, the
 * forecast versions given from its creation, the forecast frozen in `state` at `frozenAt`,
 * and its category, changed when it was measured.
 */
export async function insertMeasuredTrackedCase(
  db: Database,
  plan: MeasuredCasePlan,
): Promise<MeasuredTrackedCase> {
  const { playerId, game, createdAt } = plan;
  const created = new Date(createdAt);
  const measurement = measurementAt(game);
  const measured = await insertAwaitingCase(db, {
    playerId,
    overrides: { ...measurement, referenceInstantAt: created, createdAt: created, ...plan.ruled },
  });
  const event = await insertDetectedEvent(db, {
    playerId,
    overrides: { caseId: measured.id, referenceAt: created, createdAt: created, ...plan.event },
  });
  const tracked = await insertTrackedCase(db, {
    caseId: measured.id,
    overrides: frozenColumns(plan),
  });
  for (const [rank, version] of plan.versions.entries()) {
    const effectiveAt = new Date(createdAt + rank * HOUR_MS);
    await insertForecastVersion(db, {
      trackedCaseId: tracked.id,
      overrides: { effectiveAt, ...version },
    });
  }
  await insertCategoryChange(db, {
    trackedCaseId: tracked.id,
    overrides: {
      changedAt: measurement.computedAt,
      category: plan.category,
      normalizedGap: GAP,
      gapStatus: 'final',
    },
  });
  return { tracked, event };
}

/** A case of the testing set: created the day before its game, the player's profile frozen at tip-off, confirmed. */
export function testingSetPlan(playerId: string, game: LeagueGame): MeasuredCasePlan {
  return {
    playerId,
    game,
    createdAt: toEpochMs(game.startAt - DAY_MS),
    versions: [PROFILE_FORECAST],
    state: 'frozen',
    forecast: PROFILE_FORECAST,
    frozenAt: game.startAt,
    category: 'confirmed',
  };
}

// The parts of the table in the order of their games among the sixth player's final games of
// 2024-25 with team 1, the game whose start the measured-game change replaced among them.
const GAME_ORDER = [
  'testingSet',
  'lateForecast',
  'recordedAfterTipOff',
  'excludedAfterTipOff',
  'replacedGame',
  'measuredGameChanged',
] as const;
type GamePart = (typeof GAME_ORDER)[number];

/** The plans of the sixth player's cases, one per part of the table, each at its part's game. */
function followedPlans(playerId: string, game: (part: GamePart) => LeagueGame) {
  const of = (part: GamePart) => testingSetPlan(playerId, game(part));
  const replaced = game('replacedGame');
  return {
    testingSet: of('testingSet'),
    lateForecast: {
      ...of('lateForecast'),
      versions: [NO_FORECAST],
      state: 'late',
      forecast: TREND_FORECAST,
      frozenAt: toEpochMs(game('lateForecast').startAt + DAY_MS),
      category: 'refuted',
    },
    recordedAfterTipOff: {
      ...of('recordedAfterTipOff'),
      createdAt: toEpochMs(game('recordedAfterTipOff').startAt + 2 * HOUR_MS),
      versions: [],
      state: 'none',
      forecast: NO_FORECAST,
      category: 'no_forecast',
    },
    excludedAfterTipOff: {
      ...of('excludedAfterTipOff'),
      category: 'neutral',
      ruled: { status: 'excluded', statusWithoutDecision: 'measured' },
    },
    measuredGameChanged: {
      ...of('measuredGameChanged'),
      createdAt: toEpochMs(replaced.startAt - DAY_MS),
      frozenAt: replaced.startAt,
    },
  } satisfies Record<string, MeasuredCasePlan>;
}

/**
 * A validation table with cases in every part (SUI-06, SUI-17, SUI-23 to SUI-25, CL-SUI-02,
 * CL-SUI-11, CL-SUI-19): media storms of the sixth invented player, followed, each measured
 * at one of his first six final games of 2024-25 with team 1, one in the testing set, one with
 * a late forecast of the general trend, one recorded two hours after tip-off without forecast,
 * one excluded by a decision the day after its game, and one whose measured game a decision
 * moved, an hour after the start of the game it replaced, his fifth, to his sixth, which had
 * not started; and the archived row of the eighth player, withdrawn, his case of 2025-26 with
 * team 4 in the testing set. Writes nothing once the sixth player has cases.
 */
async function validationTable(db: Database): Promise<unknown> {
  await insertEventType(db);
  const followed = await insertPlayer(db, { source: 'p06' });
  if ((await db.$count(cases, eq(cases.playerId, followed.id))) > 0) {
    return null;
  }
  const withdrawn = await insertPlayer(db, { source: 'p08', overrides: { status: 'withdrawn' } });
  const teamOne = await finalTeamGames(db, '2024-25', '1');
  const game = (part: GamePart) =>
    firstRow(teamOne.slice(GAME_ORDER.indexOf(part)), 'a final game of team 1');
  const teamFour = firstRow(await finalTeamGames(db, '2025-26', '4'), 'a final game of team 4');
  const plans = followedPlans(followed.id, game);
  const write = async (plan: MeasuredCasePlan) => {
    const { tracked } = await insertMeasuredTrackedCase(db, plan);
    return tracked;
  };
  const written = {
    testingSet: await write(plans.testingSet),
    lateForecast: await write(plans.lateForecast),
    recordedAfterTipOff: await write(plans.recordedAfterTipOff),
    excludedAfterTipOff: await write(plans.excludedAfterTipOff),
    measuredGameChanged: await write(plans.measuredGameChanged),
    archived: await write(testingSetPlan(withdrawn.id, teamFour)),
  };
  const replacedStart = game('replacedGame').startAt;
  const decisions = [
    await insertTrackedDecision(db, {
      trackedCaseId: written.excludedAfterTipOff.id,
      overrides: { decidedAt: new Date(plans.excludedAfterTipOff.game.startAt + DAY_MS) },
    }),
    await insertTrackedDecision(db, {
      trackedCaseId: written.measuredGameChanged.id,
      overrides: {
        kind: 'reference_date_corrected',
        effect: 'measured_game_change',
        decidedAt: new Date(replacedStart + HOUR_MS),
        replacedGameStartAt: new Date(replacedStart),
      },
    }),
  ];
  return { ...written, decisions };
}

/** The 19:30 US Eastern tip-off of the clock's game day, or of the next one once it has come. */
function tonightTipOff(): EpochMs {
  const at = now();
  const today = gameDay(at);
  const tonight = localOccurrenceInstant(today, TIP_OFF_TIME, US_EASTERN);
  return tonight > at
    ? tonight
    : localOccurrenceInstant(addDays(today, 1), TIP_OFF_TIME, US_EASTERN);
}

/** The team of the league whose source identifier is `ref`. */
async function teamOf(db: Database, ref: string): Promise<number> {
  const rows = await db
    .select({ id: teamSourceRefs.teamId })
    .from(teamSourceRefs)
    .where(eq(teamSourceRefs.sourceTeamRef, ref));
  return firstRow(rows, `team ${ref}`).id;
}

/**
 * Schedules tonight's game of team 1 at home against team 2, its tip-off the 19:30 US Eastern of
 * the clock's game day, or of the next one once it has come (STA-31), and gives its identifier.
 */
export async function scheduleTonight(db: Database): Promise<number> {
  await insertLeagueSeason(db, CURRENT_SEASON);
  const tipOff = tonightTipOff();
  const fetchedAt = new Date(now());
  const rows = await db
    .insert(games)
    .values({
      statsSource: 'sportsdataverse_espn',
      sourceGameRef: TONIGHT_GAME_REF,
      season: CURRENT_SEASON,
      phase: 'regular_season',
      status: 'scheduled',
      scheduledStartAt: new Date(tipOff),
      gameDayOn: gameDay(tipOff),
      homeTeamId: await teamOf(db, '1'),
      awayTeamId: await teamOf(db, '2'),
      lastFetchedAt: fetchedAt,
      scheduleChangedAt: fetchedAt,
    })
    .returning({ id: games.id });
  return firstRow(rows, 'tonight’s game').id;
}

/** The validation part of the world of alerts, tracking and Telegram, Lot 2 (SUI-23): `validation-table`. */
export const alertsTrackingTelegramLot2Validation: World = {
  'validation-table': validationTable,
};
