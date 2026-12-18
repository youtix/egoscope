import { describe, expect, it } from 'vitest';

import { BACKTEST_VALUE_LABELS } from './backtest-value-labels';
import { VALUE_LABELS, valueLabel } from './value-labels';

describe('the value labels of the backtest requests and the coverage', () => {
  it('[VUE-08] are sets that VALUE_LABELS takes whole, so that valueLabel reads each of them', () => {
    const sets = Object.entries(BACKTEST_VALUE_LABELS);
    const taken = new Map<string, unknown>(Object.entries(VALUE_LABELS));

    expect(sets.map(([set]) => set)).toStrictEqual([
      'BacktestRequestKind',
      'BacktestRequestTrigger',
      'PlayerCoverageSituation',
    ]);
    expect(sets.filter(([set, values]) => taken.get(set) !== values)).toStrictEqual([]);
  });

  it('[BKT-01] [BKT-10] labels a request by its kind and its trigger, and a player by his coverage', () => {
    expect(
      (['initial', 'supplement', 'full_redo'] as const).map((value) =>
        valueLabel('BacktestRequestKind', value),
      ),
    ).toStrictEqual(['Initial request', 'Supplementary request', 'Full redo']);
    expect(valueLabel('BacktestRequestTrigger', 'manual_action')).toBe('Requested by you');
    expect(valueLabel('BacktestRequestTrigger', 'incomplete_import')).toBe('Incomplete import');
    expect(
      (['unprofiled', 'profiled'] as const).map((value) =>
        valueLabel('PlayerCoverageSituation', value),
      ),
    ).toStrictEqual(['No backtest yet', 'Profiled']);
  });
});
