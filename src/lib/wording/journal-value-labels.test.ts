import { describe, expect, it } from 'vitest';

import { JOURNAL_VALUE_LABELS } from './journal-value-labels';
import { VALUE_LABELS, valueLabel } from './value-labels';

describe('the names of the scheduled tasks and of the incident kinds', () => {
  it('[TRV-26] are sets of the value labels, whole', () => {
    expect(VALUE_LABELS.TaskKey).toBe(JOURNAL_VALUE_LABELS.TaskKey);
    expect(VALUE_LABELS.IncidentKind).toBe(JOURNAL_VALUE_LABELS.IncidentKind);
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
});
