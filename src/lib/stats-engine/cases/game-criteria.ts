// The two doubtful-case criteria that judge a game rather than a case (SEN-14, SEN-15,
// CL-SEN-10): the calculated condition of unusual stakes, read from the game's phase and
// elimination flag, and the opponent's strength, read from its regular-season records.
// The criteria of a measured case (doubtful-criteria.ts) and the known-context caveat of
// an alert sheet's expected game (alerts/expected-game-context.ts) both go through them.
// The flagged stakes of a context indication (CL-SEN-28) are not theirs: each caller
// reads them itself.

import type { TeamWinLossRecord } from '../schedule/team-record';
import type { EngineParams, GamePhase, TeamId } from '../types';

// sensitivity.opponentWinShareLow and sensitivity.opponentWinShareHigh are percentages.
const PERCENT = 100;

/** The sensitivity parameters of the unusual-stakes and opponent-strength criteria (SEN-14, SEN-15). */
export type GameCriteriaParams = Pick<
  EngineParams['sensitivity'],
  | 'allPlayoffGamesUnusualStakes'
  | 'opponentMinGames'
  | 'opponentWinShareLow'
  | 'opponentWinShareHigh'
>;

/** What a criterion of one game gives (CL-SEN-10). */
export type GameCriterion<Values> =
  | Readonly<{ status: 'triggered'; triggeringValues: Values }>
  | Readonly<{ status: 'not_triggered' }>
  | Readonly<{ status: 'not_evaluable' }>;

/** A game's phase and its elimination flag, null when unknown or not a playoff game (STA-07, CL-STA-18). */
export type StakesGame = Readonly<{ phase: GamePhase; isEliminationGame: boolean | null }>;

/** A play-in game, or a playoff game with its elimination flag (SEN-14, CL-STA-18). */
export type CalculatedStakesValues =
  | Readonly<{ phase: 'play_in' }>
  | Readonly<{ phase: 'playoffs'; isEliminationGame: boolean | null }>;

/**
 * The opponent's regular-season records (SEN-15, CL-SEN-10): of the game's season, that
 * game left out, and of the season before; undefined where no game of its is known.
 */
export type OpponentRecords = Readonly<{
  season: TeamWinLossRecord | undefined;
  previousSeason: TeamWinLossRecord | undefined;
}>;

/** The opponent's record behind its share of wins, and whether it is the previous season's (SEN-15). */
export type JudgedRecord = TeamWinLossRecord & Readonly<{ isPreviousSeason: boolean }>;

const NOT_TRIGGERED: GameCriterion<never> = { status: 'not_triggered' };
const NOT_EVALUABLE: GameCriterion<never> = { status: 'not_evaluable' };

/**
 * The calculated condition of unusual stakes (SEN-14, CL-SEN-10, CL-STA-18): every
 * play-in game; a playoff game that eliminates a team, or any playoff game with
 * sensitivity.allPlayoffGamesUnusualStakes; not evaluable for another playoff game whose
 * elimination flag is unknown; never a regular-season game.
 */
export function calculatedStakes(
  game: StakesGame,
  params: GameCriteriaParams,
): GameCriterion<CalculatedStakesValues> {
  const { phase, isEliminationGame } = game;
  if (phase === 'regular_season') {
    return NOT_TRIGGERED;
  }
  if (phase === 'play_in') {
    return { status: 'triggered', triggeringValues: { phase } };
  }
  if (isEliminationGame === true || params.allPlayoffGamesUnusualStakes) {
    return { status: 'triggered', triggeringValues: { phase, isEliminationGame } };
  }
  return isEliminationGame === null ? NOT_EVALUABLE : NOT_TRIGGERED;
}

/** The team that `teamId` meets in `game`, whose two teams are set (SEN-15, CL-STA-14). */
export function opponentOf(
  game: Readonly<{ homeTeamId: TeamId; awayTeamId: TeamId }>,
  teamId: TeamId,
): TeamId {
  return game.homeTeamId === teamId ? game.awayTeamId : game.homeTeamId;
}

/** The games of a record (STA-06). */
function gameCount(record: TeamWinLossRecord): number {
  return record.wins + record.losses;
}

/**
 * The opponent's record that its level is judged on (SEN-15, CL-SEN-10, CL-STA-19): the
 * final regular-season games of the game's season, that game alone left out, the later
 * ones included, and those played so far for a season under way; with fewer than
 * sensitivity.opponentMinGames of them, the whole regular season before; none when that
 * one holds no game either.
 */
function judgedRecord(
  records: OpponentRecords,
  params: GameCriteriaParams,
): JudgedRecord | undefined {
  const { season, previousSeason } = records;
  if (season !== undefined && gameCount(season) >= params.opponentMinGames) {
    return { ...season, isPreviousSeason: false };
  }
  return previousSeason !== undefined && gameCount(previousSeason) > 0
    ? { ...previousSeason, isPreviousSeason: true }
    : undefined;
}

/**
 * Opponent strength (SEN-15, CL-SEN-10, CL-STA-19): the opponent's share of wins in its
 * judged record is strictly below sensitivity.opponentWinShareLow or strictly above
 * sensitivity.opponentWinShareHigh, compared without a division, so that a share of
 * exactly 25 % stays normal. Without a record, the criterion is not evaluable.
 */
export function opponentStrength(
  records: OpponentRecords,
  params: GameCriteriaParams,
): GameCriterion<JudgedRecord> {
  const record = judgedRecord(records, params);
  if (record === undefined) {
    return NOT_EVALUABLE;
  }
  const games = gameCount(record);
  const isUnusual =
    PERCENT * record.wins < params.opponentWinShareLow * games ||
    PERCENT * record.wins > params.opponentWinShareHigh * games;
  return isUnusual ? { status: 'triggered', triggeringValues: record } : NOT_TRIGGERED;
}
