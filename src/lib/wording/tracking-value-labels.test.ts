import { describe, expect, it } from 'vitest';

import { TRACKING_VALUE_LABELS } from './tracking-value-labels';
import { VALUE_LABELS, valueLabel } from './value-labels';

describe('the value labels of the tracking screens and the validation', () => {
  it('[VUE-08] are sets that VALUE_LABELS takes whole, so that valueLabel reads each of them', () => {
    const sets = Object.entries(TRACKING_VALUE_LABELS);
    const taken = new Map<string, unknown>(Object.entries(VALUE_LABELS));

    expect(sets.map(([set]) => set)).toStrictEqual(['ValidationRowScope', 'OverallSubrowKind']);
    expect(sets.filter(([set, values]) => taken.get(set) !== values)).toStrictEqual([]);
  });

  it('[SUI-23] labels the four scopes of a row of the validation table that have a label', () => {
    expect(
      (['type', 'player', 'player_type_pair', 'overall'] as const).map((scope) =>
        valueLabel('ValidationRowScope', scope),
      ),
    ).toStrictEqual(['Type', 'Player', 'Player and type', 'Overall']);
  });

  it('[SUI-28] labels the three sub-rows of the overall row by the source and the level of the forecast', () => {
    expect(
      (['probable_profile', 'possible_profile', 'general_trend'] as const).map((kind) =>
        valueLabel('OverallSubrowKind', kind),
      ),
    ).toStrictEqual(['Probable profile', 'Possible profile', 'General trend']);
  });
});
