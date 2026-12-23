import { describe, expect, it } from 'vitest';

import { PLAYER_VALUE_LABELS } from './player-value-labels';
import { VALUE_LABELS, valueLabel } from './value-labels';

describe('the value labels of the followed players', () => {
  it('[VUE-08] are sets that VALUE_LABELS takes whole, so that valueLabel reads each of them', () => {
    const sets = Object.entries(PLAYER_VALUE_LABELS);
    const taken = new Map<string, unknown>(Object.entries(VALUE_LABELS));

    expect(sets.map(([set]) => set)).toStrictEqual([
      'PlayerStatusChangeReason',
      'TeamChangeOrigin',
      'TeamChangeVerification',
      'NameVariantKind',
    ]);
    expect(sets.filter(([set, values]) => taken.get(set) !== values)).toStrictEqual([]);
  });

  it('[JOU-15] [CL-JOU-12] labels the five reasons of a status change, in the order of the closed list', () => {
    expect(
      (
        [
          'prolonged_absence',
          'end_of_career',
          'left_nba',
          'insufficient_exposure',
          'other',
        ] as const
      ).map((reason) => valueLabel('PlayerStatusChangeReason', reason)),
    ).toStrictEqual([
      'Prolonged absence',
      'End of career',
      'Left the NBA',
      'Insufficient exposure',
      'Other',
    ]);
  });

  it('[JOU-13] [CL-JOU-03] [JOU-08] labels the origin and the mark of a team change, and the kind of a name variant', () => {
    expect([
      valueLabel('TeamChangeOrigin', 'observed'),
      valueLabel('TeamChangeOrigin', 'entered'),
      valueLabel('TeamChangeVerification', 'unverified'),
      valueLabel('TeamChangeVerification', 'verified', { date: 'Wed 18 Nov 2026' }),
      valueLabel('NameVariantKind', 'spelling'),
      valueLabel('NameVariantKind', 'nickname'),
    ]).toStrictEqual([
      'Observed',
      'Entered',
      'Not yet verified',
      'Verified by the game of Wed 18 Nov 2026',
      'Spelling variant',
      'Nickname',
    ]);
  });
});
