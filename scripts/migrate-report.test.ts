import { describe, expect, it } from 'vitest';

import { doneLines, explain, failureOf } from './migrate-report';

import type { BackupFailureCause, BeforeMigrationFailure } from '@/lib/backups';

// The name of a stored backup, as the step gives it.
const NAME = 'egoscope-backup-20261120T081500Z-before_update.bin';
// What the build log says after a failure that leaves the structure as it was.
const UNCHANGED = 'The structure is unchanged, and the previous version keeps serving.';
// What the build log says of a failed backup, before its cause.
const BACKUP_FAILED = 'the backup before the migrations failed, so nothing was migrated:';

describe('the build log of the deploy step', () => {
  it.each<{ cause: BackupFailureCause; words: string }>([
    {
      cause: 'missing_key',
      words:
        'the backup key is missing: set BACKUP_ENCRYPTION_KEY, then deploy again. Every update that changes the structure stops here until it is set.',
    },
    {
      cause: 'missing_token',
      words:
        'the backup storage is not configured or refused its token: set BACKUP_GITHUB_REPOSITORY and BACKUP_GITHUB_TOKEN, then deploy again. Every update that changes the structure stops here until they are set.',
    },
    {
      cause: 'storage_unreachable',
      words: 'the backup storage could not be reached: deploy again once it answers.',
    },
    {
      cause: 'storage_not_private',
      words: 'the backup repository is not private: make it private, then deploy again.',
    },
    { cause: 'upload_failed', words: 'the backup could not be uploaded: deploy again.' },
    {
      cause: 'verification_failed',
      words: 'the stored backup could not be verified: deploy again.',
    },
  ])(
    '[TRV-55] [CL-TRV-04] says what to do about a backup that failed with $cause, and that the structure is unchanged',
    ({ cause, words }) => {
      expect(failureOf({ kind: 'backup_failed', cause, incident: { state: 'opened' } })).toBe(
        `${BACKUP_FAILED} ${words} ${UNCHANGED} The incident "backup failed" is open.`,
      );
    },
  );

  it.each<{ failure: BeforeMigrationFailure; text: string }>([
    {
      failure: {
        kind: 'backup_failed',
        cause: 'upload_failed',
        incident: { state: 'already_open' },
      },
      text: `${BACKUP_FAILED} the backup could not be uploaded: deploy again. ${UNCHANGED} The incident "backup failed" was already open.`,
    },
    {
      failure: {
        kind: 'backup_failed',
        cause: 'upload_failed',
        incident: { state: 'not_written', reason: '42703' },
      },
      text: `${BACKUP_FAILED} the backup could not be uploaded: deploy again. ${UNCHANGED} The incident "backup failed" could not be written: 42703.`,
    },
    {
      failure: { kind: 'database_unreadable', reason: '57P01' },
      text: `the database could not be read for the backup before the migrations: 57P01. ${UNCHANGED}`,
    },
    {
      failure: { kind: 'unclassified_table', table: 'hand_made' },
      text: `the database holds the table hand_made, which the schema does not declare: add its name to src/lib/backups/former-tables.ts, as archived or outside the archive. ${UNCHANGED}`,
    },
    {
      failure: { kind: 'unmapped_column', table: 'restore_reports', column: 'amount' },
      text: `the column restore_reports.amount has a type that the backup cannot write: give the archive a builder for it. ${UNCHANGED}`,
    },
    {
      failure: {
        kind: 'migration_failed',
        error: { kind: 'migration-failed', reason: '42P07' },
        backup: NAME,
      },
      text: `the migrations could not be applied, and the structure is unchanged: 42P07 The backup ${NAME} stays stored.`,
    },
    {
      failure: {
        kind: 'migration_failed',
        error: { kind: 'migration-failed', reason: 'ECONNREFUSED' },
        backup: null,
      },
      text: 'the migrations could not be applied, and the structure is unchanged: ECONNREFUSED',
    },
  ])(
    '[TRV-55] [TRV-76] [CL-TRV-04] says $failure.kind with its incident, its code and the backup it leaves stored',
    ({ failure, text }) => {
      expect(failureOf(failure)).toBe(text);
    },
  );

  it('[TRV-76] calls a database layer without a connection string after a valid environment a bug', () => {
    expect(explain({ kind: 'database-not-configured' })).toBe(
      'the database layer found no connection string although the environment was valid, which is a bug: report it.',
    );
  });

  it.each([
    {
      registration: { written: true, inDoubt: false } as const,
      last: {
        stream: 'info',
        text: `✔ db:migrate: the backup ${NAME} is in the register and rotated.`,
      },
    },
    {
      registration: { written: true, inDoubt: true } as const,
      last: {
        stream: 'info',
        text: `✔ db:migrate: the backup ${NAME} is in the register and rotated, and the register is in doubt.`,
      },
    },
    {
      registration: { written: false, step: 'rotation', reason: '42P01' } as const,
      last: {
        stream: 'error',
        text: `✖ db:migrate: the backup ${NAME} is stored, but its rotation could not be written: 42P01. The next rotation registers it.`,
      },
    },
  ])(
    '[TRV-55] [CL-TRV-04] names the stored backup, then says what became of its registration, on the error stream when it was not written',
    ({ registration, last }) => {
      expect(doneLines({ backup: 'stored', name: NAME, registration })).toStrictEqual([
        {
          stream: 'info',
          text: `✔ db:migrate: the database was backed up as ${NAME} before the migrations.`,
        },
        last,
      ]);
    },
  );

  it.each([
    { why: 'up_to_date', text: 'no migration was pending' },
    { why: 'first_installation', text: 'a first installation holds no data to back up' },
  ] as const)('[TRV-55] says why it took no backup: $why', ({ why, text }) => {
    expect(doneLines({ backup: 'not_needed', why })).toStrictEqual([
      { stream: 'info', text: `db:migrate: no backup before the migrations, since ${text}.` },
    ]);
  });
});
