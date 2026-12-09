import { describe, expect, it } from 'vitest';

import { OVERALL_SUBROW_KINDS } from './case-place';
import { currentHistoricalMeanGap, historicalMembers } from './historical-mean-gap';

import type { TableHistoricalCase } from './historical-mean-gap';
import type { ValidationRowPlace } from './table-rows';

// Raw values are compared to 1e-9 (CL-STA-09).
const DIGITS = 9;

// Invented identifiers.
const PLAYER_A = 'player-a';
const PLAYER_B = 'player-b';
const PLAYER_C = 'player-c';
const TYPE_X = 'type-x';
const TYPE_Y = 'type-y';

const OVERALL: ValidationRowPlace = { scope: 'overall' };
const SUBROWS = OVERALL_SUBROW_KINDS.map((subrowKind): ValidationRowPlace => ({
  scope: 'overall_subrow',
  subrowKind,
}));

const near = (value: number): unknown => expect.closeTo(value, DIGITS);

/** A valid historical case whose measured game starts at its identifier. */
function historicalCase(
  caseId: number,
  at: Readonly<{ playerId: string; eventTypeId: string; normalizedGap: number }>,
): TableHistoricalCase {
  return { caseId, measuredGameScheduledStartAt: caseId, ...at };
}

/** The mean gap and the count of the historical cases of each row, null for a row without one. */
function meanGapsOf(
  places: readonly ValidationRowPlace[],
  cases: readonly TableHistoricalCase[],
): (readonly number[] | null)[] {
  const members = historicalMembers(cases);
  return places.map((place) => {
    const summary = currentHistoricalMeanGap(place, members);
    return summary === null ? null : [summary.meanGap, summary.count];
  });
}

describe('currentHistoricalMeanGap', () => {
  it('[SUI-23] [SUI-24] [CL-SUI-02] gives each row the current mean gap of its valid historical cases, every one for the overall row and none for a sub-row', () => {
    const cases = [
      historicalCase(101, { playerId: PLAYER_A, eventTypeId: TYPE_X, normalizedGap: 0.5 }),
      historicalCase(102, { playerId: PLAYER_A, eventTypeId: TYPE_Y, normalizedGap: 1 }),
      historicalCase(103, { playerId: PLAYER_B, eventTypeId: TYPE_X, normalizedGap: -0.3 }),
    ];
    const places: ValidationRowPlace[] = [
      OVERALL,
      { scope: 'type', eventTypeId: TYPE_X },
      { scope: 'type', eventTypeId: TYPE_Y },
      { scope: 'player', playerId: PLAYER_A },
      { scope: 'player_type_pair', playerId: PLAYER_A, eventTypeId: TYPE_X },
      { scope: 'player_type_pair', playerId: PLAYER_B, eventTypeId: TYPE_X },
      { scope: 'player', playerId: PLAYER_C },
      ...SUBROWS,
    ];
    expect(meanGapsOf(places, cases)).toStrictEqual([
      [near(1.2 / 3), 3],
      [near(0.1), 2],
      [1, 1],
      [near(0.75), 2],
      [near(0.5), 1],
      [near(-0.3), 1],
      // Player C, without a historical case, and the three sub-rows.
      ...Array.from({ length: 4 }, () => null),
    ]);
  });

  it('[SUI-24] [CL-STA-09] sums the historical cases in the order of their measured games, to the bit, whatever the input order', () => {
    // (0.1 + 0.2) + 0.3 is 0.6000000000000001 and (0.3 + 0.2) + 0.1 is 0.6.
    const mean = (0.1 + 0.2 + 0.3) / 3;
    // Case 3 holds the latest game: the cases sum from case 1 to case 3.
    const cases = [0.3, 0.2, 0.1].map((normalizedGap, index) =>
      historicalCase(3 - index, { playerId: PLAYER_A, eventTypeId: TYPE_Y, normalizedGap }),
    );
    const places: ValidationRowPlace[] = [OVERALL, { scope: 'player', playerId: PLAYER_A }];
    expect(meanGapsOf(places, cases)).toStrictEqual([
      [mean, 3],
      [mean, 3],
    ]);
  });
});
