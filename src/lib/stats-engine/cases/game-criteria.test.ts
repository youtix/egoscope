import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import engineParams from '@data/fixtures/stats-engine/engine-params.json';

import { calculatedStakes, opponentOf, opponentStrength } from './game-criteria';

import type { TeamWinLossRecord } from '../schedule/team-record';
import type { GamePhase } from '../types';
import type {
  CalculatedStakesValues,
  GameCriteriaParams,
  GameCriterion,
  JudgedRecord,
  OpponentRecords,
  StakesGame,
} from './game-criteria';

// The registry's defaults, held once in data/fixtures/stats-engine/engine-params.json: not
// every playoff game unusual (SEN-14); shares of 25 % and 75 % of at least 10 games (SEN-15).
const DEFAULTS: GameCriteriaParams = engineParams.sensitivity;
const ALL_PLAYOFFS: GameCriteriaParams = { ...DEFAULTS, allPlayoffGamesUnusualStakes: true };
// A raised set, which an owner may choose: shares of 30 % and 60 % of at least 5 games.
const RAISED: GameCriteriaParams = {
  ...DEFAULTS,
  opponentWinShareLow: 30,
  opponentWinShareHigh: 60,
  opponentMinGames: 5,
};

// The registry's ranges of the opponent parameters (src/lib/params/registry/sensitivity.ts)
// and the games of a regular season.
const HIGHEST_LOW_SHARE = 49;
const LOWEST_HIGH_SHARE = 51;
const WHOLE_SHARE = 100;
const SEASON_GAMES = 82;
// A thorough draw of the property: the share sits on a bound in a small part of the draws.
const PROPERTY_RUNS = 2000;
// fast-check's 2,000 draws take a few hundred milliseconds; a slow runner gets ten times that.
const PROPERTY_TIMEOUT_MS = 10_000;

const FLAGS: readonly (boolean | null)[] = [true, false, null];

const NOT_TRIGGERED: GameCriterion<never> = { status: 'not_triggered' };
const NOT_EVALUABLE: GameCriterion<never> = { status: 'not_evaluable' };

/** The calculated stakes of a game of `phase` for each flag, true, false then null. */
function stakesByFlag(
  phase: GamePhase,
  params: GameCriteriaParams,
): readonly GameCriterion<CalculatedStakesValues>[] {
  return FLAGS.map((isEliminationGame) => {
    const game: StakesGame = { phase, isEliminationGame };
    return calculatedStakes(game, params);
  });
}

/** A playoff game's calculated stakes, triggered with its flag. */
function playoffStakes(isEliminationGame: boolean | null): GameCriterion<CalculatedStakesValues> {
  return { status: 'triggered', triggeringValues: { phase: 'playoffs', isEliminationGame } };
}

const PLAY_IN_STAKES: GameCriterion<CalculatedStakesValues> = {
  status: 'triggered',
  triggeringValues: { phase: 'play_in' },
};

/** A record of `wins` and `losses`. */
function record(wins: number, losses: number): TeamWinLossRecord {
  return { wins, losses };
}

/** Opponent strength triggered by `wins` and `losses` of the season, or of the season before. */
function strong(
  wins: number,
  losses: number,
  isPreviousSeason: boolean,
): GameCriterion<JudgedRecord> {
  return { status: 'triggered', triggeringValues: { wins, losses, isPreviousSeason } };
}

/** A regular-season record of 0 to 82 games, or none. */
const RECORD = fc.option(
  fc
    .integer({ min: 0, max: SEASON_GAMES })
    .chain((games) => fc.integer({ min: 0, max: games }).map((wins) => record(wins, games - wins))),
  { nil: undefined },
);

// The two bounds and the minimum of games are drawn as integers inside the registry's
// ranges, as the registry holds them: a division of two integers is exact when its quotient
// is an integer, so the oracle's share is exact at an integer bound, where the comparison
// is strict.
const OPPONENT_PARAMS = fc.record({
  allPlayoffGamesUnusualStakes: fc.boolean(),
  opponentMinGames: fc.integer({ min: 1, max: SEASON_GAMES }),
  opponentWinShareLow: fc.integer({ min: 0, max: HIGHEST_LOW_SHARE }),
  opponentWinShareHigh: fc.integer({ min: LOWEST_HIGH_SHARE, max: WHOLE_SHARE }),
});

/**
 * The oracle of opponent strength, written apart from the code, which multiplies: the
 * season's record from the minimum of games on, else the season before's when it holds a
 * game, and the share of wins of that record by a division.
 */
function expectedStrength(
  { season, previousSeason }: OpponentRecords,
  params: GameCriteriaParams,
): GameCriterion<JudgedRecord> {
  const candidates: readonly (JudgedRecord | undefined)[] = [
    season !== undefined && season.wins + season.losses >= params.opponentMinGames
      ? { ...season, isPreviousSeason: false }
      : undefined,
    previousSeason !== undefined && previousSeason.wins + previousSeason.losses > 0
      ? { ...previousSeason, isPreviousSeason: true }
      : undefined,
  ];
  const judged = candidates.find((candidate) => candidate !== undefined);
  if (judged === undefined) {
    return NOT_EVALUABLE;
  }
  const share = (WHOLE_SHARE * judged.wins) / (judged.wins + judged.losses);
  return share < params.opponentWinShareLow || share > params.opponentWinShareHigh
    ? { status: 'triggered', triggeringValues: judged }
    : NOT_TRIGGERED;
}

describe('calculatedStakes', () => {
  it('[SEN-14] [CL-SEN-10] [CL-STA-18] judges all 18 combinations of phase, elimination flag and sensitivity.allPlayoffGamesUnusualStakes', () => {
    for (const params of [DEFAULTS, ALL_PLAYOFFS]) {
      expect(stakesByFlag('regular_season', params)).toStrictEqual([
        NOT_TRIGGERED,
        NOT_TRIGGERED,
        NOT_TRIGGERED,
      ]);
      expect(stakesByFlag('play_in', params)).toStrictEqual([
        PLAY_IN_STAKES,
        PLAY_IN_STAKES,
        PLAY_IN_STAKES,
      ]);
    }
    expect(stakesByFlag('playoffs', DEFAULTS)).toStrictEqual([
      playoffStakes(true),
      NOT_TRIGGERED,
      NOT_EVALUABLE,
    ]);
    expect(stakesByFlag('playoffs', ALL_PLAYOFFS)).toStrictEqual([
      playoffStakes(true),
      playoffStakes(false),
      playoffStakes(null),
    ]);
  });
});

describe('opponentStrength', () => {
  it.each<{ label: string; records: OpponentRecords; expected: GameCriterion<JudgedRecord> }>([
    {
      label: '18–58, none before',
      records: { season: record(18, 58), previousSeason: undefined },
      expected: strong(18, 58, false),
    },
    {
      label: '41–41, none before',
      records: { season: record(41, 41), previousSeason: undefined },
      expected: NOT_TRIGGERED,
    },
    {
      label: '20–60, exactly 25 %',
      records: { season: record(20, 60), previousSeason: undefined },
      expected: NOT_TRIGGERED,
    },
    {
      label: '60–20, exactly 75 %',
      records: { season: record(60, 20), previousSeason: undefined },
      expected: NOT_TRIGGERED,
    },
    {
      label: '19–61, just below 25 %',
      records: { season: record(19, 61), previousSeason: undefined },
      expected: strong(19, 61, false),
    },
    {
      label: '61–19, just above 75 %',
      records: { season: record(61, 19), previousSeason: undefined },
      expected: strong(61, 19, false),
    },
    {
      label: '2–8, 10 games, before 41–41',
      records: { season: record(2, 8), previousSeason: record(41, 41) },
      expected: strong(2, 8, false),
    },
    {
      label: '1–8, 9 games, before 70–12',
      records: { season: record(1, 8), previousSeason: record(70, 12) },
      expected: strong(70, 12, true),
    },
    {
      label: '1–8, before 41–41',
      records: { season: record(1, 8), previousSeason: record(41, 41) },
      expected: NOT_TRIGGERED,
    },
    {
      label: '1–8, before 0–0',
      records: { season: record(1, 8), previousSeason: record(0, 0) },
      expected: NOT_EVALUABLE,
    },
    {
      label: 'none this season, before 18–64',
      records: { season: undefined, previousSeason: record(18, 64) },
      expected: strong(18, 64, true),
    },
    {
      label: 'none this season, before 1–0',
      records: { season: undefined, previousSeason: record(1, 0) },
      expected: strong(1, 0, true),
    },
    {
      label: '5–4, none before',
      records: { season: record(5, 4), previousSeason: undefined },
      expected: NOT_EVALUABLE,
    },
    {
      label: 'no record at all',
      records: { season: undefined, previousSeason: undefined },
      expected: NOT_EVALUABLE,
    },
  ])(
    '[SEN-15] [CA-SEN-09] [CL-SEN-10] judges an opponent at $label by the default bounds',
    ({ records, expected }) => {
      expect(opponentStrength(records, DEFAULTS)).toStrictEqual(expected);
    },
  );

  it('[SEN-15] judges the opponent by the bounds and the minimum of games it is given', () => {
    expect(
      opponentStrength({ season: record(3, 2), previousSeason: undefined }, RAISED),
    ).toStrictEqual(NOT_TRIGGERED);
    expect(
      opponentStrength({ season: record(4, 1), previousSeason: undefined }, RAISED),
    ).toStrictEqual(strong(4, 1, false));
    expect(
      opponentStrength({ season: record(1, 3), previousSeason: record(29, 71) }, RAISED),
    ).toStrictEqual(strong(29, 71, true));
  });

  it(
    '[SEN-15] [CL-SEN-10] is triggered exactly when the judged share of wins is strictly outside the bounds',
    () => {
      fc.assert(
        fc.property(RECORD, RECORD, OPPONENT_PARAMS, (season, previousSeason, params) => {
          const records = { season, previousSeason };

          expect(opponentStrength(records, params)).toStrictEqual(
            expectedStrength(records, params),
          );
        }),
        { numRuns: PROPERTY_RUNS },
      );
    },
    PROPERTY_TIMEOUT_MS,
  );
});

describe('opponentOf', () => {
  it('[SEN-15] gives the away team to the home team and the home team to the away team', () => {
    const game = { homeTeamId: 7, awayTeamId: 12 };

    expect(opponentOf(game, 7)).toBe(12);
    expect(opponentOf(game, 12)).toBe(7);
  });
});
