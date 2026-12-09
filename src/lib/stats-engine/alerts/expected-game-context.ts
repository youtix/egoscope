// What the known-context caveat of an alert sheet reads of its expected game (ALE-15,
// ALE-16, D-19): whether the statistics give it high stakes and whether its opponent's
// strength would make a case doubtful, by the rules of cases/game-criteria.ts (SEN-14,
// SEN-15). A criterion that is not evaluable gives no reason, and a type's switched-off
// criterion hides none, since the caveat concerns the game (ADR 0016). The flagged
// indications of the events are sheetCaveats' own (CL-SEN-28), and no clock is read: the
// records the caller passes decide which results count (CL-SEN-10).

import { calculatedStakes, opponentOf, opponentStrength } from '../cases/game-criteria';

import type { GameCriteriaParams } from '../cases/game-criteria';
import type { TeamWinLossRecord } from '../schedule/team-record';
import type { GamePhase, TeamId } from '../types';
import type { SheetCaveatsInput } from './caveats';

/**
 * What the known-context caveat reads of a sheet's expected game (ALE-15, ALE-16, SEN-14,
 * SEN-15): the game, whose two teams are set (CL-STA-14), the team the player belongs to
 * in it, its elimination flag as `games.is_elimination_game` holds it (STA-07,
 * CL-STA-18), and every team's regular-season record of its season, that game left out,
 * and of the season before (STA-06, CL-SEN-10).
 */
export type ExpectedGameFacts = Readonly<{
  game: Readonly<{ phase: GamePhase; homeTeamId: TeamId; awayTeamId: TeamId }>;
  teamId: TeamId;
  isEliminationGame: boolean | null;
  teamRecords: Readonly<{
    season: ReadonlyMap<TeamId, TeamWinLossRecord>;
    previousSeason: ReadonlyMap<TeamId, TeamWinLossRecord>;
  }>;
}>;

const NO_EXPECTED_GAME: SheetCaveatsInput['expectedGame'] = {
  isHighStakes: false,
  isOpponentDoubtful: false,
};

/**
 * What a sheet's expected game gives its known-context caveat (ALE-15, ALE-16, D-19,
 * SEN-14, SEN-15, CL-SEN-10): high stakes exactly when the calculated stakes are
 * triggered, a doubtful opponent exactly when opponent strength is triggered, read from
 * the opponent's records in the two maps; neither while no expected game is known.
 */
export function expectedGameContext(
  expected: ExpectedGameFacts | null,
  params: GameCriteriaParams,
): SheetCaveatsInput['expectedGame'] {
  if (expected === null) {
    return NO_EXPECTED_GAME;
  }
  const { game, teamId, isEliminationGame, teamRecords } = expected;
  const opponentId = opponentOf(game, teamId);
  const stakes = calculatedStakes({ phase: game.phase, isEliminationGame }, params);
  const opponent = opponentStrength(
    {
      season: teamRecords.season.get(opponentId),
      previousSeason: teamRecords.previousSeason.get(opponentId),
    },
    params,
  );
  return {
    isHighStakes: stakes.status === 'triggered',
    isOpponentDoubtful: opponent.status === 'triggered',
  };
}
