import { describe, expect, it } from 'vitest';

import registryKeys from '@data/fixtures/params/registry-keys.json';
import engineParams from '@data/fixtures/stats-engine/engine-params.json';

import { rebuildSeries } from '../schedule/series';
import { sheetCaveats } from './caveats';
import { expectedGameContext } from './expected-game-context';

import type { GameCriteriaParams } from '../cases/game-criteria';
import type { SeriesGame } from '../schedule/series';
import type { TeamWinLossRecord } from '../schedule/team-record';
import type { GamePhase, TeamId } from '../types';
import type { CaveatThresholds } from './caveat-thresholds';
import type { Caveat, CaveatSection } from './caveats';
import type { ExpectedGameFacts } from './expected-game-context';

/** The registry's default of a parameter that is no calculation parameter. */
function registryDefault(key: string): number {
  const entry = registryKeys.find((candidate) => candidate.key === key);
  if (typeof entry?.default !== 'number') {
    throw new TypeError(`The registry fixture gives ${key} no number default.`);
  }
  return entry.default;
}

// The registry's defaults: not every playoff game unusual (SEN-14); shares of 25 % and
// 75 % of at least 10 games (SEN-15); and the thresholds of the caveats.
const DEFAULTS: GameCriteriaParams = engineParams.sensitivity;
const ALL_PLAYOFFS: GameCriteriaParams = { ...DEFAULTS, allPlayoffGamesUnusualStakes: true };
const THRESHOLDS: CaveatThresholds = {
  minValidCases: engineParams.sensitivity.minValidCases,
  trendMinPlayers: engineParams.sensitivity.trendMinPlayers,
  detectionThreshold: registryDefault('detection.threshold'),
  confidenceVigilanceMargin: registryDefault('alerts.confidenceVigilanceMargin'),
};

// The two teams of the expected game, at home and away, and a third team.
const HOME = 1;
const AWAY = 2;
const OTHER_TEAM = 3;
const DAY = 86_400_000;
// The first game of the series, at 19:30 New York time on 2 January 2025.
const FIRST_GAME = 1_735_864_200_000;

// Games 3 and 6 of a rebuilt 2022-23 first-round series of six final games, two days
// apart, between his team, at home, and the away team, which wins Games 1, 3, 5 and 6: the
// rebuild reads the season only for the length of the round, best of seven in 2022-23.
const [GAME_3, GAME_6] = rebuildSeries(
  '2022-23',
  Array.from('ohohoo', (winner, index): SeriesGame => ({
    id: index + 1,
    phase: 'playoffs',
    status: 'final',
    homeTeamId: HOME,
    awayTeamId: AWAY,
    finalScore: winner === 'h' ? { home: 101, away: 99 } : { home: 99, away: 101 },
    scheduledStartAt: FIRST_GAME + 2 * index * DAY,
    roundLabel: null,
    sourceGameNumber: null,
  })),
  false,
).flatMap(({ games }) => games.filter(({ gameNumber }) => gameNumber === 3 || gameNumber === 6));

/** A record of `wins` and `losses`. */
function record(wins: number, losses: number): TeamWinLossRecord {
  return { wins, losses };
}

type Records = readonly (readonly [TeamId, TeamWinLossRecord])[];

/** What an expected game's facts may change: his team, and the teams' records. */
type FactsOverrides = Readonly<{ teamId?: TeamId; season?: Records; previousSeason?: Records }>;

/**
 * The facts of an expected game of `phase` between the home and the away team, his team
 * at home unless `overrides` says otherwise; the away team at 41–41 this season and no
 * record of the season before unless `overrides` gives the records.
 */
function facts(
  phase: GamePhase,
  isEliminationGame: boolean | null,
  overrides: FactsOverrides = {},
): ExpectedGameFacts {
  return {
    game: { phase, homeTeamId: HOME, awayTeamId: AWAY },
    teamId: overrides.teamId ?? HOME,
    isEliminationGame,
    teamRecords: {
      season: new Map(overrides.season ?? [[AWAY, record(41, 41)]]),
      previousSeason: new Map<TeamId, TeamWinLossRecord>(overrides.previousSeason),
    },
  };
}

/** One section whose one detected event says no return from injury and normal stakes. */
const SECTION: CaveatSection = {
  eventTypeId: 'trade-request',
  isTypeNotCovered: false,
  isCalendarDerived: false,
  hasSwitchedOffCriterion: false,
  events: [
    {
      playerEventId: 1,
      origin: 'detected',
      isDismissed: false,
      context: { injuryReturn: 'no', gameStakes: 'normal' },
      detectionConfidence: null,
      isDatingToVerify: false,
    },
  ],
  profile: null,
  trend: null,
};

/** The known-context caveats of a sheet of SECTION whose expected game is `expected`. */
function knownContext(expected: ExpectedGameFacts): readonly Caveat[] {
  const input = {
    sections: [SECTION],
    expectedGame: expectedGameContext(expected, DEFAULTS),
    isLate: false,
    hasRelatedSheet: false,
  };
  return sheetCaveats(input, THRESHOLDS).filter(({ kind }) => kind === 'known_context');
}

/** Whether, in a regular-season game, his opponent makes a case doubtful by `params`. */
function isOpponentDoubtful(overrides: FactsOverrides, params = DEFAULTS): boolean {
  return expectedGameContext(facts('regular_season', null, overrides), params).isOpponentDoubtful;
}

/** Whether his opponent is doubtful with the default parameters, then with `change` applied. */
function opponentDoubtOf(
  overrides: FactsOverrides,
  change: Partial<GameCriteriaParams>,
): readonly boolean[] {
  return [isOpponentDoubtful(overrides), isOpponentDoubtful(overrides, { ...DEFAULTS, ...change })];
}

/** Whether the expected game has high stakes by the statistics. */
function isHighStakes(expected: ExpectedGameFacts, params: GameCriteriaParams): boolean {
  return expectedGameContext(expected, params).isHighStakes;
}

describe('expectedGameContext', () => {
  it('[ALE-16] [SEN-14] [STA-07] [CA-ALE-08] gives high stakes to Game 6 of a rebuilt series, whose loss eliminates his team, and a known-context caveat to its sheet', () => {
    const game6 = facts('playoffs', GAME_6?.isEliminationGame ?? null);

    expect(GAME_6?.isEliminationGame).toBe(true);
    expect(expectedGameContext(game6, DEFAULTS)).toStrictEqual({
      isHighStakes: true,
      isOpponentDoubtful: false,
    });
    expect(knownContext(game6)).toStrictEqual([
      { kind: 'known_context', knownContextReasons: ['high_stakes'] },
    ]);
  });

  it('[ALE-16] [SEN-14] [STA-07] gives no high stakes to Game 3 of that series at one win apiece, and no known-context caveat to its sheet', () => {
    const game3 = facts('playoffs', GAME_3?.isEliminationGame ?? null);

    expect(GAME_3?.isEliminationGame).toBe(false);
    expect(expectedGameContext(game3, DEFAULTS)).toStrictEqual({
      isHighStakes: false,
      isOpponentDoubtful: false,
    });
    expect(knownContext(game3)).toStrictEqual([]);
  });

  it('[SEN-14] [CL-SEN-10] [CL-STA-18] gives high stakes to a play-in game, and to a playoff game of unknown flag only while every playoff game is unusual, never to a regular-season game', () => {
    expect(isHighStakes(facts('play_in', null), DEFAULTS)).toBe(true);
    expect(isHighStakes(facts('playoffs', null), DEFAULTS)).toBe(false);
    expect(isHighStakes(facts('playoffs', null), ALL_PLAYOFFS)).toBe(true);
    expect(isHighStakes(facts('regular_season', null), ALL_PLAYOFFS)).toBe(false);
  });

  it('[SEN-15] [CA-SEN-09] [CL-SEN-10] reads the record of his opponent, at home or away, and not that of another team', () => {
    expect(isOpponentDoubtful({ season: [[AWAY, record(18, 58)]] })).toBe(true);
    expect(isOpponentDoubtful({ teamId: AWAY, season: [[HOME, record(18, 58)]] })).toBe(true);
    expect(
      isOpponentDoubtful({
        season: [
          [OTHER_TEAM, record(18, 58)],
          [HOME, record(18, 58)],
          [AWAY, record(41, 41)],
        ],
      }),
    ).toBe(false);
  });

  it('[SEN-15] [CA-SEN-09] [CL-SEN-10] judges by the season record once it holds enough games, falls back on the record of the season before, and finds no doubtful opponent without a record', () => {
    expect(
      isOpponentDoubtful({
        season: [[AWAY, record(41, 41)]],
        previousSeason: [[AWAY, record(18, 64)]],
      }),
    ).toBe(false);
    expect(
      isOpponentDoubtful({
        season: [[AWAY, record(18, 58)]],
        previousSeason: [[AWAY, record(41, 41)]],
      }),
    ).toBe(true);
    expect(
      isOpponentDoubtful({
        season: [[AWAY, record(1, 8)]],
        previousSeason: [[AWAY, record(18, 64)]],
      }),
    ).toBe(true);
    expect(
      isOpponentDoubtful({
        season: [[OTHER_TEAM, record(41, 41)]],
        previousSeason: [[AWAY, record(18, 64)]],
      }),
    ).toBe(true);
    expect(
      isOpponentDoubtful({
        season: [[OTHER_TEAM, record(18, 58)]],
        previousSeason: [[OTHER_TEAM, record(18, 64)]],
      }),
    ).toBe(false);
  });

  it('[SEN-15] [CL-SEN-10] judges his opponent by the least games, the low share and the high share it is given, each one apart', () => {
    const fewGames: FactsOverrides = { season: [[AWAY, record(4, 1)]] };
    const withSeasonBefore: FactsOverrides = {
      season: [[AWAY, record(8, 1)]],
      previousSeason: [[AWAY, record(41, 41)]],
    };
    const strong: FactsOverrides = { season: [[AWAY, record(60, 22)]] };
    const weak: FactsOverrides = { season: [[AWAY, record(22, 60)]] };

    expect(opponentDoubtOf(fewGames, { opponentMinGames: 5 })).toStrictEqual([false, true]);
    expect(opponentDoubtOf(withSeasonBefore, { opponentMinGames: 9 })).toStrictEqual([false, true]);
    expect(opponentDoubtOf(strong, { opponentWinShareHigh: 70 })).toStrictEqual([false, true]);
    expect(opponentDoubtOf(weak, { opponentWinShareLow: 30 })).toStrictEqual([false, true]);
  });

  it('[ALE-16] [ALE-15] gives neither high stakes nor a doubtful opponent while no expected game is known', () => {
    expect(expectedGameContext(null, ALL_PLAYOFFS)).toStrictEqual({
      isHighStakes: false,
      isOpponentDoubtful: false,
    });
  });
});
