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
      'TypeRejectionReason',
      'TypeWithdrawalReasonKind',
      'SubstantiveChangeScope',
      'TypeSheetChangeKind',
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

  it('[TAX-13] labels each reason of the closed list of a rejection, in its order', () => {
    expect(
      (
        ['not_clean', 'not_datable', 'duplicate_of_existing_type', 'out_of_scope', 'other'] as const
      ).map((value) => valueLabel('TypeRejectionReason', value)),
    ).toStrictEqual([
      'Not clean',
      'Not datable',
      'Duplicate of an existing type',
      'Out of scope',
      'Other',
    ]);
  });

  it('[CL-TAX-11] writes the reason of a merge or a split with the types it names', () => {
    expect([
      valueLabel('TypeWithdrawalReasonKind', 'merged_into', { type: 'Media storm' }),
      valueLabel('TypeWithdrawalReasonKind', 'split_into', {
        types: 'Public feud, Locker-room feud',
      }),
    ]).toStrictEqual(['Merged into Media storm', 'Split into Public feud, Locker-room feud']);
  });

  it('[TAX-22] [TAX-24] [TAX-25] labels each scope of a substantive change', () => {
    expect(
      (['broadens', 'narrows', 'both'] as const).map((value) =>
        valueLabel('SubstantiveChangeScope', value),
      ),
    ).toStrictEqual(['Broadens the type', 'Narrows the type', 'Both']);
  });

  it('[TAX-21] [TAX-22] labels each kind of an entry of the change history', () => {
    expect(
      (['formal', 'substantive', 'criterion_switch'] as const).map((value) =>
        valueLabel('TypeSheetChangeKind', value),
      ),
    ).toStrictEqual(['Formal change', 'Substantive change', 'Criterion switch changed']);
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
