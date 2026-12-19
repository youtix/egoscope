// The validation part of the world of alerts, tracking and Telegram, Lot 2 (module map,
// testing): tracked cases measured in every part of the validation table.
import { eq } from 'drizzle-orm';

import { caseManualDecisions, cases, caseTriggeredCriteria } from '@/lib/db';
import { toEpochMs } from '@/lib/time';

import { insertPlayer } from '../factories/players';
import { insertEventType } from '../factories/taxonomy';
import { insertTrackedDecision } from '../factories/tracking';
import { firstRow } from '../rows';
import {
  finalTeamGames,
  insertMeasuredTrackedCase,
  testingSetPlan,
} from './alerts-tracking-telegram-lot2-shared';

import type { World } from '../scenarios';
import type {
  ForecastColumns,
  LeagueGame,
  MeasuredCasePlan,
} from './alerts-tracking-telegram-lot2-shared';
import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';
import type { TrackedCaseRow } from '@/lib/tracking';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
// The gaps that give the category of a case whose forecast is an increase, at the default
// threshold of 0.25 (SUI-22): 0.1 is neutral and -0.5 refutes it, as 0.5 confirms it.
const NEUTRAL_GAP = 0.1;
const REFUTING_GAP = -0.5;
// The reference date of the case whose measured game moved, as the owner corrected it (CL-SUI-19):
// half an hour into the game it replaced, so that his next game is the first to start after it.
const CORRECTED_REFERENCE_AFTER_START_MS = HOUR_MS / 2;
// The owner's manual decisions on a followed case (SEN-17): an exclusion for unusual stakes,
// and the reinstatement that a wrong indication of context calls for.
const EXCLUSION = {
  kind: 'exclude',
  exclusionReason: 'unusual_stakes',
  previousStatus: 'measured',
} as const;
const REINSTATEMENT = {
  kind: 'reinstate',
  reinstatementReason: 'incorrect_context_indication',
  previousStatus: 'excluded',
} as const;
// The forecasts a case may carry besides the player's profile (SUI-08): the general trend, a
// probable increase of 0.3 over twelve cases, of high confidence; and no forecast.
const TREND_GAP = 0.3;
const TREND_CASES = 12;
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

// The parts of the table in the order of their games among the sixth player's final games of
// 2024-25 with team 1, the game whose start the measured-game change replaced among them.
const GAME_ORDER = [
  'testingSet',
  'lateForecast',
  'recordedAfterTipOff',
  'excludedAfterTipOff',
  'replacedGame',
  'measuredGameChanged',
  'reinstatedAfterTipOff',
] as const;
type GamePart = (typeof GAME_ORDER)[number];

/** The columns that date a case at `at` rather than at its creation, on it and on its detected event. */
function datedAt(at: number) {
  return { ruled: { referenceInstantAt: new Date(at) }, event: { referenceAt: new Date(at) } };
}

/** The plans of the sixth player's cases, one per part of the table, each at its part's game. */
function followedPlans(playerId: string, game: (part: GamePart) => LeagueGame) {
  const of = (part: GamePart) => testingSetPlan(playerId, game(part));
  const replaced = game('replacedGame');
  return {
    testingSet: of('testingSet'),
    lateForecast: {
      ...of('lateForecast'),
      version: NO_FORECAST,
      state: 'late',
      forecast: TREND_FORECAST,
      frozenAt: toEpochMs(game('lateForecast').startAt + DAY_MS),
      gap: REFUTING_GAP,
      category: 'refuted',
    },
    recordedAfterTipOff: {
      ...of('recordedAfterTipOff'),
      createdAt: toEpochMs(game('recordedAfterTipOff').startAt + 2 * HOUR_MS),
      ...datedAt(game('recordedAfterTipOff').startAt - DAY_MS),
      version: null,
      state: 'none',
      forecast: NO_FORECAST,
      category: 'no_forecast',
    },
    excludedAfterTipOff: {
      ...of('excludedAfterTipOff'),
      gap: NEUTRAL_GAP,
      category: 'neutral',
      ruled: { status: 'excluded', statusWithoutDecision: 'measured' },
    },
    measuredGameChanged: {
      ...of('measuredGameChanged'),
      createdAt: toEpochMs(replaced.startAt - DAY_MS),
      frozenAt: replaced.startAt,
      ...datedAt(replaced.startAt + CORRECTED_REFERENCE_AFTER_START_MS),
    },
    reinstatedAfterTipOff: {
      ...of('reinstatedAfterTipOff'),
      ruled: { statusWithoutDecision: 'measured' },
    },
  } satisfies Record<string, MeasuredCasePlan>;
}

// The sixth player's cases that the owner's decisions touch.
type Written = Readonly<
  Record<'excludedAfterTipOff' | 'measuredGameChanged' | 'reinstatedAfterTipOff', TrackedCaseRow>
>;
type ManualDecision = typeof EXCLUSION | typeof REINSTATEMENT;

/**
 * Records the owner's manual decision on the case of `on.tracked`, measured at `on.game`
 * (SEN-17), with the decision of the tracked case that it makes, an exit or an entry, at
 * `decidedAt` (SUI-17); gives the identifier of the first and the row of the second.
 */
async function decideOn(
  db: Database,
  on: Readonly<{ tracked: TrackedCaseRow; game: LeagueGame }>,
  decision: Readonly<{ manual: ManualDecision; decidedAt: EpochMs }>,
) {
  const decidedAt = new Date(decision.decidedAt);
  const manual = await db
    .insert(caseManualDecisions)
    .values({
      caseId: on.tracked.caseId,
      measuredGameId: on.game.id,
      decidedAt,
      ...decision.manual,
    })
    .returning({ id: caseManualDecisions.id });
  const isExit = decision.manual.kind === 'exclude';
  const tracked = await insertTrackedDecision(db, {
    trackedCaseId: on.tracked.id,
    overrides: {
      kind: isExit ? 'case_excluded' : 'case_reinstated',
      effect: isExit ? 'exit' : 'entry',
      decidedAt,
    },
  });
  return { manualId: firstRow(manual, 'the manual decision').id, tracked };
}

/**
 * The owner's decisions on the sixth player's cases, each after the tip-off of the game it
 * names (SEN-11, SEN-17, SUI-17, CL-SUI-10, CL-SUI-19): the exclusion of one case the day after
 * its game, with the manual criterion that it gives the case; the move of another's measured
 * game, an hour after the start of the game it replaced, to a game that had not started; and,
 * on a third case, an exclusion two days after its game, then its reinstatement, recorded last
 * but decided a day earlier, so that the case stands by an entry that is not its latest instant.
 */
async function decide(db: Database, written: Written, game: (part: GamePart) => LeagueGame) {
  const excluded = { tracked: written.excludedAfterTipOff, game: game('excludedAfterTipOff') };
  const exclusion = await decideOn(db, excluded, {
    manual: EXCLUSION,
    decidedAt: toEpochMs(excluded.game.startAt + DAY_MS),
  });
  await db.insert(caseTriggeredCriteria).values({
    caseId: excluded.tracked.caseId,
    criterion: 'manual',
    triggeringValues: { decisionId: exclusion.manualId },
  });
  const replacedStart = game('replacedGame').startAt;
  const change = await insertTrackedDecision(db, {
    trackedCaseId: written.measuredGameChanged.id,
    overrides: {
      kind: 'reference_date_corrected',
      effect: 'measured_game_change',
      decidedAt: new Date(replacedStart + HOUR_MS),
      replacedGameStartAt: new Date(replacedStart),
    },
  });
  const reinstated = {
    tracked: written.reinstatedAfterTipOff,
    game: game('reinstatedAfterTipOff'),
  };
  const at = (days: number) => toEpochMs(reinstated.game.startAt + days * DAY_MS);
  const reverted = await decideOn(db, reinstated, { manual: EXCLUSION, decidedAt: at(2) });
  const reinstatement = await decideOn(db, reinstated, { manual: REINSTATEMENT, decidedAt: at(1) });
  return [exclusion.tracked, change, reverted.tracked, reinstatement.tracked];
}

/**
 * A validation table with cases in every part (SUI-06, SUI-17, SUI-22 to SUI-25, CL-SUI-02,
 * CL-SUI-10, CL-SUI-11, CL-SUI-19): media storms of the sixth invented player, followed, each
 * measured at one of his first seven final games of 2024-25 with team 1, one in the testing set,
 * one with a late forecast of the general trend that it refutes, one recorded two hours after
 * tip-off without forecast, one excluded after its game, neutral, one whose measured game moved,
 * his fifth replaced by his sixth once its reference date was corrected into the fifth, and one
 * excluded then reinstated after its game, as `decide` says; and the archived row of the eighth player, withdrawn, his case of 2025-26 with team 4
 * in the testing set. Writes nothing once the sixth player has cases.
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
    reinstatedAfterTipOff: await write(plans.reinstatedAfterTipOff),
  };
  const archived = await write(testingSetPlan(withdrawn.id, teamFour));
  return { ...written, archived, decisions: await decide(db, written, game) };
}

/** The validation part of the world of alerts, tracking and Telegram, Lot 2 (SUI-23): `validation-table`. */
export const alertsTrackingTelegramLot2Validation: World = {
  'validation-table': validationTable,
};
