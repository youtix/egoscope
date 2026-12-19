import { describe, expect, it } from 'vitest';

import { BACKTEST_VALUE_LABELS } from './backtest-value-labels';
import { VALUE_LABELS, valueLabel } from './value-labels';

describe('the value labels of a backtest request', () => {
  it('[VUE-08] are sets that VALUE_LABELS takes whole, so that valueLabel reads each of them', () => {
    const sets = Object.entries(BACKTEST_VALUE_LABELS);
    const taken = new Map<string, unknown>(Object.entries(VALUE_LABELS));

    expect(sets.map(([set]) => set)).toStrictEqual([
      'BacktestRequestKind',
      'BacktestRequestTrigger',
      'RequestCancellationReason',
      'ImportRefusalReason',
    ]);
    expect(sets.filter(([set, values]) => taken.get(set) !== values)).toStrictEqual([]);
  });

  it('[IHM-27] labels the kind, the trigger and the reason of a cancellation of a request', () => {
    expect(
      (['initial', 'supplement', 'full_redo'] as const).map((kind) =>
        valueLabel('BacktestRequestKind', kind),
      ),
    ).toStrictEqual(['Initial request', 'Supplementary request', 'Full redo']);
    expect(valueLabel('BacktestRequestTrigger', 'manual_action')).toBe('Requested by you');
    expect(valueLabel('BacktestRequestTrigger', 'incomplete_import')).toBe('Incomplete import');
    expect(valueLabel('RequestCancellationReason', 'player_withdrawn')).toBe('Player withdrawn');
  });

  it('[IMP-24] labels the reason of a remaining refusal', () => {
    expect(valueLabel('ImportRefusalReason', 'public_date_malformed')).toBe(
      'Public date not in an accepted form',
    );
  });
});
