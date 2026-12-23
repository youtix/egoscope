import { describe, expect, it } from 'vitest';

import { TAXONOMY_VALUE_LABELS } from './taxonomy-value-labels';
import { VALUE_LABELS, valueLabel } from './value-labels';

describe('the value labels of the event types', () => {
  it('[TAX-01] are sets that VALUE_LABELS takes whole, so that valueLabel reads each of them', () => {
    const sets = Object.entries(TAXONOMY_VALUE_LABELS);
    const taken = new Map<string, unknown>(Object.entries(VALUE_LABELS));

    expect(sets.map(([set]) => set)).toStrictEqual(['DocumentationDifficulty']);
    expect(sets.filter(([set, values]) => taken.get(set) !== values)).toStrictEqual([]);
  });

  it('[TAX-01] [TAX-08] labels each documentation difficulty', () => {
    expect(
      (['easy', 'medium', 'hard'] as const).map((value) =>
        valueLabel('DocumentationDifficulty', value),
      ),
    ).toStrictEqual(['Easy', 'Medium', 'Hard']);
  });
});
