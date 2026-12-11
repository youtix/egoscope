import { describe, expect, it } from 'vitest';

import { JOURNAL_VALUE_LABELS } from './journal-value-labels';
import { VALUE_LABELS, valueLabel } from './value-labels';

describe('the value labels of the journal', () => {
  it('[TRV-41] [TRV-43] are sets that VALUE_LABELS takes whole, so that valueLabel reads each of them', () => {
    const sets = Object.entries(JOURNAL_VALUE_LABELS);
    const taken = new Map<string, unknown>(Object.entries(VALUE_LABELS));

    expect(sets.map(([set]) => set)).toStrictEqual(['JournalLevel', 'JournalEntryCategory']);
    expect(sets.filter(([set, values]) => taken.get(set) !== values)).toStrictEqual([]);
  });

  it('[TRV-41] [TRV-43] labels each category and each level of the journal as glossary section 4.1 does', () => {
    expect(VALUE_LABELS.JournalEntryCategory.map(([, label]) => label)).toStrictEqual([
      'Task',
      'Recalculation',
      'Service failure',
      'Incident',
      'Your action',
      'Import refused',
      'Parameter change',
      'Login refused',
      'Login locked',
      'Telegram message',
      'Refused trigger',
    ]);
    expect(VALUE_LABELS.JournalLevel.map(([, label]) => label)).toStrictEqual([
      'Info',
      'Warning',
      'Incident',
    ]);
    expect([
      valueLabel('JournalEntryCategory', 'user_action'),
      valueLabel('JournalLevel', 'warning'),
    ]).toStrictEqual(['Your action', 'Warning']);
  });
});
