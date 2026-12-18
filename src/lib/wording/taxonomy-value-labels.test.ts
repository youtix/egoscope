import { describe, expect, it } from 'vitest';

import { TAXONOMY_VALUE_LABELS } from './taxonomy-value-labels';
import { VALUE_LABELS, valueLabel } from './value-labels';

describe('the value labels of the event types', () => {
  it('[TAX-01] are sets that VALUE_LABELS takes whole, so that valueLabel reads each of them', () => {
    const sets = Object.entries(TAXONOMY_VALUE_LABELS);
    const taken = new Map<string, unknown>(Object.entries(VALUE_LABELS));

    expect(sets.map(([set]) => set)).toStrictEqual([
      'DocumentationDifficulty',
      'EventTypeLinkMark',
      'ExplorationMode',
      'SourceDropCause',
    ]);
    expect(sets.filter(([set, values]) => taken.get(set) !== values)).toStrictEqual([]);
  });

  it('[TAX-01] [TAX-08] labels each documentation difficulty', () => {
    expect(
      (['easy', 'medium', 'hard'] as const).map((value) =>
        valueLabel('DocumentationDifficulty', value),
      ),
    ).toStrictEqual(['Easy', 'Medium', 'Hard']);
  });

  it('[TAX-25] [TAX-29] labels the mark of an event to requalify or to distribute', () => {
    expect([
      valueLabel('EventTypeLinkMark', 'to_requalify'),
      valueLabel('EventTypeLinkMark', 'to_distribute'),
    ]).toStrictEqual(['To requalify', 'To distribute']);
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
