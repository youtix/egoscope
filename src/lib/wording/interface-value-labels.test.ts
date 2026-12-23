import { describe, expect, it } from 'vitest';

import { INTERFACE_VALUE_LABELS } from './interface-value-labels';
import { VALUE_LABELS, valueLabel } from './value-labels';

describe('the value labels of the interface and access area', () => {
  it('[VUE-08] are sets that VALUE_LABELS takes whole, so that valueLabel reads each of them', () => {
    const sets = Object.entries(INTERFACE_VALUE_LABELS);
    const taken = new Map<string, unknown>(Object.entries(VALUE_LABELS));

    expect(sets.map(([set]) => set)).toStrictEqual(['TodoSection']);
    expect(sets.filter(([set, values]) => taken.get(set) !== values)).toStrictEqual([]);
  });

  it('[IHM-20] names each section of the to-do list, in the order of the specification', () => {
    expect(
      INTERFACE_VALUE_LABELS.TodoSection.map(([section]) => valueLabel('TodoSection', section)),
    ).toStrictEqual([
      'Backtest requests to do',
      'Proposed supplementary requests',
      'Incidents',
      'Players',
      'Proposed types',
      'Events and cases to review',
    ]);
  });
});
