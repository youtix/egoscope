import { describe, expect, it } from 'vitest';

import {
  databaseSentence,
  hostSentence,
  statsSourceSentence,
  storageSentence,
} from './installation-check-sentences';

import type { BackupFailureCause, StorageCheckStep } from '@/lib/backups';
import type { StatsSourceError } from '@/lib/stats-source';

const SOURCE_SILENT = 'The stats source did not answer: run the check again later.';
const SOURCE_UNREADABLE =
  'The stats source could not be read: its address may have changed, so check it in the statistics-source sheet.';
const NOT_READ_BACK =
  'The test file did not come back as it was written: run the check again, then look at the backup repository if it fails again.';

describe('the sentences of the installation check', () => {
  it('[TRV-47] tells a database without an address from one that does not answer', () => {
    expect([
      databaseSentence({ kind: 'database-not-configured' }),
      databaseSentence({ kind: 'database-unreachable' }),
    ]).toStrictEqual([
      'The database address is missing or refused: correct the deployment variables, then deploy again.',
      'The database did not answer: run the check again in a minute, then look at the Neon console if it fails again.',
    ]);
  });

  it('[TRV-47] names the variables that the host does not give, and those that the configuration refuses', () => {
    expect([
      hostSentence({
        kind: 'missing-host-variables',
        variables: ['VERCEL_ENV', 'VERCEL_DEPLOYMENT_ID'],
      }),
      hostSentence({ kind: 'invalid-server-env', variables: ['APP_BASE_URL', 'CRON_SECRET'] }),
    ]).toStrictEqual([
      'The host does not give VERCEL_ENV, VERCEL_DEPLOYMENT_ID: turn on "Enable access to System Environment Variables" in the Vercel project settings, then deploy again.',
      'These deployment variables are missing or refused: APP_BASE_URL, CRON_SECRET. Correct them in the Vercel project settings, then deploy again.',
    ]);
  });

  it.each<readonly [StatsSourceError, string]>([
    [{ kind: 'unavailable' }, SOURCE_SILENT],
    [{ kind: 'aborted' }, SOURCE_SILENT],
    [
      { kind: 'rate_limited', retryAfterMs: null },
      'The quota of the stats source is reached: run the check again after its reset.',
    ],
    [{ kind: 'not_published' }, SOURCE_UNREADABLE],
    [{ kind: 'not_found', players: [] }, SOURCE_UNREADABLE],
    [{ kind: 'schema_changed' }, SOURCE_UNREADABLE],
    [{ kind: 'unauthorized' }, SOURCE_UNREADABLE],
  ])('[TRV-47] says what to do when the stats source answers %o', (error, problem) => {
    expect(statsSourceSentence(error)).toBe(problem);
  });

  it.each<readonly [BackupFailureCause, StorageCheckStep, string]>([
    [
      'missing_key',
      'key',
      'The key of the backups is missing: set BACKUP_ENCRYPTION_KEY to the key of your existing backups, or to a new one if you have none, then deploy again.',
    ],
    [
      'missing_token',
      'container',
      'The token of the backup storage is missing, refused or expired: create a new one in GitHub for the backup repository alone, with read and write access to its contents, set it as BACKUP_GITHUB_TOKEN, check BACKUP_GITHUB_REPOSITORY, then deploy again.',
    ],
    [
      'storage_unreachable',
      'privacy',
      'The backup storage did not answer: run the check again later, then check that the backup repository still exists.',
    ],
    [
      'storage_not_private',
      'privacy',
      'The backup repository is not private, so no backup is written: make it private in GitHub.',
    ],
    [
      'upload_failed',
      'write',
      'The backup storage did not take the test file, or its quota is reached: run the check again later.',
    ],
    ['verification_failed', 'read', NOT_READ_BACK],
    ['verification_failed', 'decrypt', NOT_READ_BACK],
    [
      'verification_failed',
      'gone',
      'The test file is still there after its deletion: turn off immutable releases in the backup repository, then delete the file there.',
    ],
  ])(
    '[TRV-47] [CL-TRV-04] says what to do about the backup storage for %s at the step %s',
    (cause, step, problem) => {
      expect(storageSentence({ ok: false, cause, step })).toBe(problem);
    },
  );
});
