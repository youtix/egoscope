import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { checkText, refusalText, stopText, summaryLines } from './restore-texts';

import type { RestoreSummary } from '@/lib/backups';

// Tuesday 1 December 2026, 09:00 UTC: the instant of the restore.
const T = toEpochMs(Date.UTC(2026, 11, 1, 9));

// A query that Postgres refused with `code`, as Drizzle gives it.
const failedQuery = (code: string) =>
  new Error('Failed query', { cause: Object.assign(new Error('refused'), { code }) });

describe('the texts of the restore command', () => {
  it.each(['42P01', '42703'])(
    '[TRV-53] [CL-TRV-06] says that a previous database without the withdrawal ledger stopped the restore (%s), which a second run would not cure',
    (code) => {
      expect(stopText(failedQuery(code), true)).toBe(
        `✖ restore: the restore stopped (${code}): the previous database does not hold the withdrawal ledger as this version reads it. Set PREVIOUS_DATABASE_URL_UNPOOLED to the database that the installation leaves, or unset it to restore without its ledger. Nothing was restored.`,
      );
    },
  );

  it.each([
    ['23502', false],
    ['23505', true],
  ])(
    '[TRV-53] says that this version cannot load an archive whose row breaks a constraint (%s), never to run the command again',
    (code, hasPrevious) => {
      expect(stopText(failedQuery(code), hasPrevious)).toBe(
        `✖ restore: the restore stopped (${code}): this version of the application cannot load this archive. Restore another backup or full export. Nothing was restored.`,
      );
    },
  );

  it.each([
    ['another code', '40P01', true],
    ['a code that holds 23 further on', '42723', true],
    ['no previous database', '42P01', false],
  ])('[TRV-53] says to run again a restore that stopped with %s', (_what, code, hasPrevious) => {
    expect(stopText(failedQuery(code), hasPrevious)).toBe(
      `✖ restore: the restore stopped (${code}); its transaction keeps all of it or none of it: run the command again.`,
    );
  });

  it.each([
    [
      { kind: 'not_authentic' as const },
      'This backup does not decrypt under BACKUP_ENCRYPTION_KEY: set the key it was made with, or take a copy of the file that has not changed.',
    ],
    [
      { kind: 'not_an_archive' as const },
      'This file is neither a complete full export nor a complete backup of Egoscope: take the file again, whole.',
    ],
    [
      { kind: 'invalid_manifest' as const },
      'The manifest of this archive cannot be read: take an archive that Egoscope made, unchanged.',
    ],
    [
      { kind: 'foreign_schema' as const },
      'This archive holds the structure of another version of Egoscope: restore it with that version.',
    ],
    [
      { kind: 'changed_file' as const, table: 'teams' },
      'The file teams.jsonl of this archive does not match its manifest: take a copy of the archive that has not changed.',
    ],
    [
      { kind: 'backup_not_found' as const, name: 'b.bin' },
      'The backup storage holds no complete backup named b.bin: give the name of a backup that the storage lists.',
    ],
    [
      { kind: 'storage_failed' as const, error: { kind: 'unavailable' as const } },
      "The backup could not be downloaded (unavailable): check the backup storage's configuration and run the command again.",
    ],
    [
      {
        kind: 'storage_failed' as const,
        error: { kind: 'deferred' as const, availableAt: toEpochMs(Date.UTC(2026, 11, 1, 10)) },
      },
      "The backup storage's quota holds the download back until 2026-12-01T10:00:00.000Z: run the command again then.",
    ],
    [
      { kind: 'storage_failed' as const, error: { kind: 'deferred' as const, availableAt: null } },
      "The backup storage's quota leaves no room for the download, whatever the hour: raise its limit in the settings, then run the command again.",
    ],
    [
      { kind: 'storage_failed' as const, error: null },
      "The backup could not be downloaded (cut_short): check the backup storage's configuration and run the command again.",
    ],
    [
      { kind: 'account' as const, error: { kind: 'initial-password-missing' as const } },
      'The target database has no account: set INITIAL_PASSWORD, from which the restore creates it.',
    ],
    [
      {
        kind: 'account' as const,
        error: { kind: 'initial-password-too-short' as const, minLength: 12 },
      },
      'The target database has no account and INITIAL_PASSWORD is too short to create it: set one of at least 12 characters.',
    ],
    [
      {
        kind: 'account' as const,
        error: { kind: 'invalid-server-env' as const, variables: ['FINGERPRINT_KEY'] },
      },
      'The server environment is invalid: FINGERPRINT_KEY.',
    ],
  ])('[TRV-53] says how to put right the refusal %j', (refusal, text) => {
    expect(refusalText(refusal)).toBe(text);
  });

  it.each([
    [
      { check: 'rows' as const, table: 'teams', expected: 3, loaded: 2 },
      'Table teams: 2 rows loaded where the manifest gives 3.',
    ],
    [
      { check: 'foreign_key' as const, table: 'team_source_refs', columns: ['team_id'], rows: 2 },
      'Table team_source_refs: 2 rows whose team_id name no row.',
    ],
    [
      { check: 'counter' as const, expected: 3, counted: 1 },
      "The withdrawn-events counter is 1, below the backup's 3.",
    ],
    [
      { check: 'merged_without_survivor' as const, types: ['quiet-surge', 'still-surge'] },
      'Types withdrawn as merged that name no surviving type: quiet-surge, still-surge.',
    ],
  ])('[TRV-53] [CL-TRV-06] names the failed check %j', (failed, text) => {
    expect(checkText(failed)).toBe(text);
  });

  const summary: RestoreSummary = {
    restoredAt: T,
    backupCreatedAt: toEpochMs(Date.UTC(2026, 8, 20, 4)),
    sourceKind: 'backup',
    counts: { players: 3, events: 41, cases: 12, researchResults: 5 },
    playersDeletedAgain: 1,
    eventsWithdrawnAgain: 2,
    eventsToCheck: [17, 23],
    ledgerCarriedOver: true,
    olderThanHorizon: true,
    horizonStart: toEpochMs(Date.UTC(2026, 9, 6, 9)),
    consistencyCheckPassed: false,
  };

  it('[TRV-53] [CA-TRV-16] [CL-TRV-06] writes the summary with its warnings', () => {
    expect(summaryLines(summary)).toStrictEqual([
      'Restored the backup of 2026-09-20T04:00:00.000Z: 3 players, 41 events, 12 cases, 5 research results.',
      'Players deleted again: 1. Events withdrawn again: 2.',
      'Changes made after 2026-09-20T04:00:00.000Z — imports, corrections, dismissals, requalifications, settings — are lost.',
      'This file is older than the fingerprint horizon: events withdrawn between 2026-09-20T04:00:00.000Z and 2026-10-06T09:00:00.000Z may be back.',
      'Events to check: several events, or none on the day but some close to it, match a withdrawal: 17, 23.',
      'The consistency check failed: the restore is kept.',
    ]);
  });

  it('[TRV-53] [CL-TRV-06] writes the warning of a ledger left behind, and no other', () => {
    const plain = {
      ...summary,
      ledgerCarriedOver: false,
      olderThanHorizon: false,
      eventsToCheck: [],
      consistencyCheckPassed: true,
    };

    expect(summaryLines(plain).slice(3)).toStrictEqual([
      'The withdrawal ledger could not be carried over: events withdrawn after 2026-09-20T04:00:00.000Z may be back and must be withdrawn again.',
      'The consistency check passed.',
    ]);
  });
});
