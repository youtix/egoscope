import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';
import { DefinitionList } from '@/lib/ui';

import { derivedGameFacts } from './event-facts';

import type { DerivedGame } from './queries';

const ZONE = 'Europe/Paris';
// 17:00 UTC on Tuesday 27 October 2026: 18:00 in Paris, and still the same day in the US.
const TIP_OFF = { scheduledStartAt: toEpochMs(Date.UTC(2026, 9, 27, 17)), isStartTimeTbd: false };
const TIP_OFF_TEXT = 'Tuesday 27 October 2026, 18:00 Paris time';
const OTTERS = { location: 'Lakeport', name: 'Otters' };
const COMETS = { location: 'Redstone', name: 'Comets' };
const BASIS = 'His recorded birthday, 26 October';

/** A game that his team games place him in: the Comets, his opponent, whom he hosts. */
const PLACED: DerivedGame = {
  tipOff: TIP_OFF,
  opponent: { venue: 'home', team: COMETS },
  teams: null,
  lastGameForOpponentOn: null,
};
/** A game that they no longer place him in: the Otters visit the Comets. */
const UNPLACED: DerivedGame = {
  tipOff: TIP_OFF,
  opponent: null,
  teams: { home: COMETS, away: OTTERS },
  lastGameForOpponentOn: null,
};

/** The facts that `derivedGameFacts` writes, each its label and its value as read, in their order. */
function factsOf(game: DerivedGame, basis: string | null): readonly (readonly [string, string])[] {
  render(<DefinitionList items={derivedGameFacts(game, basis, ZONE)} />);
  const values = screen.getAllByRole('definition');
  return screen
    .getAllByRole('term')
    .map((term, index) => [term.textContent, values[index]?.textContent ?? '']);
}

describe('derivedGameFacts', () => {
  it('[CL-IHM-21] [CL-VUE-15] writes the game, his opponent, his side and the basis of a game that places him', () => {
    expect(factsOf(PLACED, BASIS)).toStrictEqual([
      ['Derived game', TIP_OFF_TEXT],
      ['Opponent', 'Redstone Comets'],
      ['Home or away', 'Home'],
      ['Basis of the derivation', BASIS],
    ]);
  });

  it('[CL-IHM-21] [CL-VUE-15] writes the side of an away game as away', () => {
    const away: DerivedGame = { ...PLACED, opponent: { venue: 'away', team: OTTERS } };

    expect(factsOf(away, null)).toStrictEqual([
      ['Derived game', TIP_OFF_TEXT],
      ['Opponent', 'Lakeport Otters'],
      ['Home or away', 'Away'],
    ]);
  });

  it('[CL-VUE-15] writes both teams, the away team first and no side, in the one fact of a game that no longer places him', () => {
    expect(factsOf(UNPLACED, null)).toStrictEqual([
      ['Derived game', `${TIP_OFF_TEXT} Lakeport Otters at Redstone Comets`],
    ]);
  });

  it('[CL-VUE-15] writes the basis after the fact of a game that no longer places him', () => {
    expect(factsOf(UNPLACED, BASIS)).toStrictEqual([
      ['Derived game', `${TIP_OFF_TEXT} Lakeport Otters at Redstone Comets`],
      ['Basis of the derivation', BASIS],
    ]);
  });

  it('[CL-VUE-15] writes the tip-off alone when the schedule names neither his opponent nor both teams', () => {
    const unnamed: DerivedGame = { ...UNPLACED, teams: null };

    expect(factsOf(unnamed, null)).toStrictEqual([['Derived game', TIP_OFF_TEXT]]);
  });
});
