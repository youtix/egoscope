import { describe, expect, it } from 'vitest';

import { TAXONOMY_VALUE_LABELS } from './taxonomy-value-labels';
import { VALUE_LABELS, valueLabel } from './value-labels';

describe('the value labels of the event taxonomy screens', () => {
  it('[VUE-08] are sets that VALUE_LABELS takes whole, so that valueLabel reads each of them', () => {
    const sets = Object.entries(TAXONOMY_VALUE_LABELS);
    const taken = new Map<string, unknown>(Object.entries(VALUE_LABELS));

    expect(sets.map(([set]) => set)).toStrictEqual(['ExplorationMode', 'SourceDropCause']);
    expect(sets.filter(([set, values]) => taken.get(set) !== values)).toStrictEqual([]);
  });

  it('[TAX-16] labels the two modes of an exploration', () => {
    expect(
      (['general', 'targeted'] as const).map((mode) => valueLabel('ExplorationMode', mode)),
    ).toStrictEqual(['General', 'Targeted']);
  });

  it('[IMP-14] [CL-TAX-04] labels each cause of a dropped illustration source, in the order of the glossary', () => {
    expect(TAXONOMY_VALUE_LABELS.SourceDropCause.map(([, text]) => text)).toStrictEqual([
      'Not a complete article address',
      'Home page',
      'Disallowed domain',
      'Publication date missing',
      'Publication date malformed',
      'Published after the import day',
    ]);
    expect(valueLabel('SourceDropCause', 'home_page')).toBe('Home page');
  });
});
