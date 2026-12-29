import { describe, expect, it } from 'vitest';

import { JOURNAL_VALUE_LABELS } from './journal-value-labels';
import { VALUE_LABELS, valueLabel } from './value-labels';

describe('the value labels of the journal', () => {
  it('[TRV-26] [TRV-41] [TRV-43] are sets that VALUE_LABELS takes whole, so that valueLabel reads each of them', () => {
    const sets = Object.entries(JOURNAL_VALUE_LABELS);
    const taken = new Map<string, unknown>(Object.entries(VALUE_LABELS));

    expect(sets.map(([set]) => set)).toStrictEqual([
      'JournalLevel',
      'JournalEntryCategory',
      'TaskRunTrigger',
      'TaskRunResult',
      'ParameterOrigin',
      'BackupDay',
      'TaskKey',
      'IncidentKind',
    ]);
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

  it('[TRV-26] [CL-TRV-23] labels each result of a run as glossary section 4.1 does', () => {
    expect(VALUE_LABELS.TaskRunResult.map(([value, label]) => `${value}: ${label}`)).toStrictEqual([
      'succeeded: Succeeded',
      'failed: Failed',
      'interrupted: Interrupted',
      'source_late: Source late',
    ]);
    expect(valueLabel('TaskRunResult', 'source_late')).toBe('Source late');
  });

  it('[TRV-26] [TRV-33] labels each trigger of a run as glossary section 4.1 does', () => {
    expect(VALUE_LABELS.TaskRunTrigger.map(([value, label]) => `${value}: ${label}`)).toStrictEqual(
      ['scheduled: Scheduled', 'on_demand: On demand'],
    );
    expect(valueLabel('TaskRunTrigger', 'on_demand')).toBe('On demand');
  });

  it('[TRV-26] labels each day of a weekly schedule as glossary section 4.1 does', () => {
    expect(
      JOURNAL_VALUE_LABELS.BackupDay.map(([day]) => valueLabel('BackupDay', day)),
    ).toStrictEqual([
      'Monday',
      'Tuesday',
      'Wednesday',
      'Thursday',
      'Friday',
      'Saturday',
      'Sunday',
      'every day',
    ]);
  });

  it('[TRV-26] names every scheduled task as glossary section 9.1 does', () => {
    expect(JOURNAL_VALUE_LABELS.TaskKey.map(([key]) => valueLabel('TaskKey', key))).toStrictEqual([
      'Schedule and statistics update',
      'Pending statistics fetch resumption',
      'Calendar derivation',
      'Recalculation',
      'Link check',
      'Data purge',
      'Backup',
      'News collection',
      'Event detection',
      'Classification queue resumption',
      'Game tracking',
      'Notification sending',
    ]);
  });

  it('[TRV-26] names every incident kind as glossary section 9.2 does, a quota kind without its service', () => {
    expect(
      JOURNAL_VALUE_LABELS.IncidentKind.map(([kind]) => valueLabel('IncidentKind', kind)),
    ).toStrictEqual([
      'Press source down',
      'Collection impossible',
      'Silent press source',
      'Add a collection time',
      'Quota reached',
      'Quota warning',
      'Database volume warning',
      'Stats source unavailable',
      'Stats source format changed',
      'Task not run',
      'Backup failed',
      'Logins refused',
      'Telegram link broken',
      'Export reminder',
    ]);
  });

  it('[TRV-34] labels the origin of a parameter as glossary section 4.1 does', () => {
    expect(
      JOURNAL_VALUE_LABELS.ParameterOrigin.map(([origin]) => valueLabel('ParameterOrigin', origin)),
    ).toStrictEqual(['Decision', 'Hypothesis', 'Local hypothesis, to be confirmed']);
  });
});
