import { describe, expect, it } from 'vitest';

import { SENSITIVITY_VALUE_LABELS } from './sensitivity-value-labels';
import { VALUE_LABELS, valueLabel } from './value-labels';

describe('the value labels of the sensitivity screens', () => {
  it('[SEN-23] [SEN-33] are sets that VALUE_LABELS takes whole, so that valueLabel reads each of them', () => {
    const sets = Object.entries(SENSITIVITY_VALUE_LABELS);
    const taken = new Map<string, unknown>(Object.entries(VALUE_LABELS));

    expect(sets.map(([set]) => set)).toStrictEqual([
      'TallyExitReason',
      'VerdictLevel',
      'ConfidenceStepDownReason',
      'CoverageWarningKind',
    ]);
    expect(sets.filter(([set, values]) => taken.get(set) !== values)).toStrictEqual([]);
  });

  it('[SEN-23] [IHM-49] labels each verdict level, in the order of its table', () => {
    expect(
      (['inconclusive', 'possible', 'probable'] as const).map((level) =>
        valueLabel('VerdictLevel', level),
      ),
    ).toStrictEqual(['Inconclusive', 'Possible', 'Probable']);
  });

  it('[SEN-33] [SEN-25] [SEN-46] labels the exits of a tally, the reasons a profile confidence steps down and the coverage warnings of a profile', () => {
    expect([
      valueLabel('TallyExitReason', 'replaced_at_import'),
      valueLabel('TallyExitReason', 'no_longer_derived'),
      valueLabel('ConfidenceStepDownReason', 'high_dispersion'),
      valueLabel('ConfidenceStepDownReason', 'fragile_verdict'),
      valueLabel('CoverageWarningKind', 'type_not_covered'),
      valueLabel('CoverageWarningKind', 'incomplete_profile'),
    ]).toStrictEqual([
      'Replaced at import',
      'No longer derived from the calendar',
      'Cases disagree',
      'Fragile verdict',
      'Type not covered by the backtest',
      'Incomplete profile',
    ]);
  });
});
