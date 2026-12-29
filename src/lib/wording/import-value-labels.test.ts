import { describe, expect, it } from 'vitest';

import { IMPORT_VALUE_LABELS } from './import-value-labels';
import { VALUE_LABELS, valueLabel } from './value-labels';

describe('the value labels of the import and its historical events', () => {
  it('[VUE-08] are sets that VALUE_LABELS takes whole, so that valueLabel reads each of them', () => {
    const sets = Object.entries(IMPORT_VALUE_LABELS);
    const taken = new Map<string, unknown>(Object.entries(VALUE_LABELS));

    expect(sets.map(([set]) => set)).toStrictEqual([
      'ImportMode',
      'ImportOutcome',
      'Precedence',
      'ResearchConfidence',
      'HistoricalEventDeletionReason',
      'ImportWarningKind',
      'SourceDropCause',
      'SpotCheckVerdict',
      'PossibleDuplicateAnswer',
    ]);
    expect(sets.filter(([set, values]) => taken.get(set) !== values)).toStrictEqual([]);
  });

  it('[IMP-19] [IMP-22] labels the three modes of an import and the six outcomes of an event', () => {
    expect(
      (['first_import', 'addition', 'replacement'] as const).map((mode) =>
        valueLabel('ImportMode', mode),
      ),
    ).toStrictEqual(['First import', 'Add to existing', 'Replace existing']);
    expect(IMPORT_VALUE_LABELS.ImportOutcome).toStrictEqual([
      ['added', 'Added'],
      ['added_with_warning', 'Added with warning'],
      ['duplicate_not_added', 'Duplicate, not added'],
      ['ignored', 'Ignored'],
      ['refused', 'Refused'],
      ['not_recorded_sensitive_data', 'Not recorded: sensitive data'],
    ]);
  });

  it('[IMP-18] [IMP-15] labels each precedence and each research confidence', () => {
    expect(
      (['established', 'uncertain', 'not_established', 'to_verify'] as const).map((value) =>
        valueLabel('Precedence', value),
      ),
    ).toStrictEqual(['Established', 'Uncertain', 'Not established', 'To verify']);
    expect(
      (['high', 'medium', 'low'] as const).map((value) => valueLabel('ResearchConfidence', value)),
    ).toStrictEqual(['High', 'Medium', 'Low']);
  });

  it('[IMP-33] labels the four reasons of a deletion, in the order of the closed list', () => {
    expect(IMPORT_VALUE_LABELS.HistoricalEventDeletionReason.map(([, text]) => text)).toStrictEqual(
      ['Inaccurate fact or false source', "Outside the type's criteria", 'Duplicate', 'Other'],
    );
  });

  it('[IMP-19] [IMP-14] [IMP-23] labels a warning with its values, a dropped source with its cause, and a spot-check verdict', () => {
    const cause = valueLabel('SourceDropCause', 'publication_date_in_future');

    expect(valueLabel('ImportWarningKind', 'source_dropped', { n: '2', cause })).toBe(
      'Source 2 dropped: Published after the import day',
    );
    expect(valueLabel('ImportWarningKind', 'text_too_long_ignored', { field: 'description' })).toBe(
      'description too long, ignored',
    );
    expect(valueLabel('ImportWarningKind', 'time_ignored')).toBe('Time ignored');
    expect(valueLabel('SpotCheckVerdict', 'inconsistent')).toBe('Inconsistent');
  });

  it('[IMP-25] [IMP-26] labels the two answers on a possible duplicate and the duplicate kept as distinct', () => {
    expect(
      (['same_fact', 'distinct_facts', 'keep_as_distinct'] as const).map((value) =>
        valueLabel('PossibleDuplicateAnswer', value),
      ),
    ).toStrictEqual(['Same fact', 'Distinct facts', 'Distinct events']);
  });
});
