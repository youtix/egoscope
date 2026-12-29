import { describe, expect, it } from 'vitest';

import { incidentName } from './incident-name';

describe('incidentName', () => {
  it('[TRV-45] names an incident that holds no service by its kind alone', () => {
    expect(incidentName({ kind: 'backup_failed', serviceRole: null })).toBe('Backup failed');
  });

  it('[TRV-45] [CL-TRV-11] names a quota incident with its service', () => {
    expect(incidentName({ kind: 'quota_warning', serviceRole: 'database' })).toBe(
      'Quota warning — Database',
    );
  });
});
