import { describe, expect, it } from 'vitest';

import { periodErrorSentence } from './period-errors';
import { sentence } from './sentence';

describe('periodErrorSentence', () => {
  it('[IHM-18] gives the sentence of a date that is not written as a date', () => {
    expect(periodErrorSentence('malformed')).toBe(
      'This date cannot be read: choose a day in the field.',
    );
  });

  it('[IHM-18] gives the sentence of a day that does not exist', () => {
    expect(periodErrorSentence('nonexistent')).toBe('This day does not exist: choose another day.');
  });

  it('[IHM-18] gives the sentence of a last day before the first day', () => {
    expect(periodErrorSentence('before_start')).toBe(
      'The last day is before the first day: choose the first day or a later one.',
    );
  });
});

describe('the shared words of a filter form and of its period', () => {
  it('[IHM-18] writes the link back and the title of the summary of refused values', () => {
    expect([
      sentence('interface.clearFilters'),
      sentence('interface.filtersNotApplied'),
    ]).toStrictEqual(['Clear the filters', 'These filters were not applied']);
  });

  it('[IHM-18] [IHM-49] writes the legend and the two dates of a period', () => {
    expect([
      sentence('interface.periodLegend'),
      sentence('interface.periodFirstDay'),
      sentence('interface.periodLastDay'),
    ]).toStrictEqual(['Period', 'First day', 'Last day']);
  });

  it('[TRV-71] [TRV-72] [CL-IHM-04] names the zone of the days of a period', () => {
    expect([
      sentence('interface.periodDays', { zone: 'Paris time' }),
      sentence('interface.periodDays', { zone: 'New York time' }),
    ]).toStrictEqual(['Days in Paris time', 'Days in New York time']);
  });
});
