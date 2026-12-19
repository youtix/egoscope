import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { exportAll, restore, restoreSummary } from '@/lib/backups';
import {
  accounts,
  cases,
  createTestDatabase,
  events,
  followedPlayers,
  imports,
  teams,
} from '@/lib/db';
import { getProfile, processRecalculationJobs, requestFullRecalculation } from '@/lib/sensitivity';
import { DATABASE_TEST_TIMEOUT_MS, MEDIA_STORM, profiledPlayer } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { checkText, refusalText, sourceOf, summaryLines } from './restore';

import type { RestoreSteps, RestoreSummary } from '@/lib/backups';
import type { Database, DatabaseResult } from '@/lib/db';
import type { StatsSourceAccess } from '@/lib/stats-source';

// The databases behind `getDb()` and `getDirectDb()`, which the export reads.
const harness = vi.hoisted(() => ({
  getDb: vi.fn<() => Promise<DatabaseResult>>(),
  getDirectDb: vi.fn<() => Promise<DatabaseResult>>(),
}));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
  getDirectDb: harness.getDirectDb,
}));

// The recalculation reads the shared fake of the statistics source.
vi.mock(import('@/lib/stats-source'), async (importOriginal) => {
  const original = await importOriginal();
  const access = (): StatsSourceAccess => ({ ok: true, source: original.fakeStatsSource() });
  return { ...original, statsSource: vi.fn(access) };
});

const ROOT = path.join(import.meta.dirname, '..');
// The command, by its full path, which no tool reads as a path relative to this folder.
const COMMAND = path.join(import.meta.dirname, 'restore.ts');
// Tuesday 1 December 2026, 09:00 UTC: the instant of the export, and of the recalculations.
const T = toEpochMs(Date.UTC(2026, 11, 1, 9));
const LATER = toEpochMs(T + 3_600_000);
const INITIAL = 'violet-ridge-lantern';
// A direct connection string to a port where nothing listens, with a password of its own.
const REFUSED_URL = 'postgresql://app:hunter2-value@127.0.0.1:2/egoscope?sslmode=verify-full';
const NOTHING = { playersDeletedAgain: 0, eventsWithdrawnAgain: 0, eventsToCheck: [] };

type Outcome = Readonly<{ status: number | null; lines: readonly string[] }>;

/**
 * Runs the command as a developer does, with these variables beside the environment of the
 * test, where every variable of the server environment starts unset (vitest.config.ts):
 * without a database URL, its target is a database in memory, empty.
 */
function run(args: readonly string[], variables: Readonly<Record<string, string>> = {}): Outcome {
  const result = spawnSync(
    'bun',
    ['--no-env-file', '--tsconfig-override=tsconfig.commands.json', COMMAND, ...args],
    { cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...variables } },
  );
  return { status: result.status, lines: `${result.stdout}${result.stderr}`.split('\n') };
}

/** The full export of `db`, as the status screen downloads it. */
async function exported(db: Database): Promise<Uint8Array> {
  harness.getDb.mockResolvedValue({ ok: true, db });
  harness.getDirectDb.mockResolvedValue({ ok: true, db });
  const download = await exportAll();
  if (!download.ok) {
    throw new Error('The export did not start.');
  }
  return new Uint8Array(await new Response(download.value.body).arrayBuffer());
}

/** A file holding `bytes`, in a folder of the test's own. */
function fileOf(bytes: Uint8Array | string): string {
  const folder = mkdtempSync(path.join(tmpdir(), 'egoscope-restore-'));
  onTestFinished(() => {
    rmSync(folder, { recursive: true, force: true });
  });
  const file = path.join(folder, 'archive.zip');
  writeFileSync(file, bytes);
  return file;
}

/** Recalculates every case, profile and trend of `db`, to the end. */
async function recalculate(db: Database): Promise<void> {
  await db.transaction(async (tx) => requestFullRecalculation(tx, 'recalculation'));
  await processRecalculationJobs({ db, budget: { endsAt: LATER } }, []);
}

/** The counts of `db` that the restore summary shows. */
const countsOf = async (db: Database) => ({
  players: await db.$count(followedPlayers),
  events: await db.$count(events),
  cases: await db.$count(cases),
  researchResults: await db.$count(imports),
});

/** A new database of the test's own. */
async function freshDatabase(): Promise<Database> {
  const created = await createTestDatabase();
  onTestFinished(created.close);
  return created.db;
}

describe('the restore command', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    onTestFinished(installFakeClock(fixedClock(T)));
  });

  it('[TRV-53] names its usage when its arguments name no file', () => {
    const { status, lines } = run([]);

    expect(status).toBe(1);
    expect(lines).toContain(
      'Usage: bun --no-env-file --tsconfig-override=tsconfig.commands.json scripts/restore.ts <file> | --backup <name>',
    );
  });

  it('[TRV-53] [CL-TRV-06] restores a full export into a new empty database, creates its account and names the next step', async () => {
    const source = await freshDatabase();
    await source.insert(teams).values({ abbreviation: 'ZZQ', name: 'Quietvale Herons' });
    const file = fileOf(await exported(source));

    const { status, lines } = run([file], { INITIAL_PASSWORD: INITIAL });

    expect(lines).toStrictEqual(
      expect.arrayContaining([
        'Restored the full export of 2026-12-01T09:00:00.000Z: 0 players, 0 events, 0 cases, 0 research results.',
        'The withdrawal ledger could not be carried over: events withdrawn after 2026-12-01T09:00:00.000Z may be back and must be withdrawn again.',
        'The consistency check passed.',
        'The target had no account: log in with INITIAL_PASSWORD, then choose a new password.',
        'Next step: run the installation check of the status screen, which rewrites the wake plan.',
      ]),
    );
    expect(lines.join('\n')).not.toContain(INITIAL);
    expect(status).toBe(0);
  });

  it('[TRV-53] [CL-TRV-04] asks for the key of a backup, and restores nothing', () => {
    const { status, lines } = run([fileOf('EGOSCOPE-BACKUP1 sealed bytes')], {
      INITIAL_PASSWORD: INITIAL,
    });

    expect(status).toBe(1);
    expect(lines).toContain(
      '✖ restore: This file is a backup, which needs BACKUP_ENCRYPTION_KEY: set it to the key the backup was made with.',
    );
  });

  it('[TRV-53] [TRV-64] stops on a previous database it cannot reach, and never names its host nor its password', async () => {
    const file = fileOf(await exported(await freshDatabase()));

    const { status, lines } = run([file], {
      INITIAL_PASSWORD: INITIAL,
      PREVIOUS_DATABASE_URL_UNPOOLED: REFUSED_URL,
    });

    expect(status).toBe(1);
    expect(lines).toContain(
      '✖ restore: the restore stopped (ECONNREFUSED); its transaction keeps all of it or none of it: run the command again.',
    );
    expect(lines.join('\n')).not.toMatch(/127\.0\.0\.1|hunter2-value/u);
  });

  it('[TRV-53] [CA-TRV-16] gives, from the export restored into an empty database and recalculated, the same counts and the same profile', async () => {
    const source = await freshDatabase();
    const profiled = await profiledPlayer(source);
    await recalculate(source);
    const bytes = await exported(source);
    const target = await freshDatabase();
    await target.insert(accounts).values({
      passwordHash: 'scrypt$hash',
      passwordStatus: 'chosen',
      initialPasswordFingerprint: 'scrypt$fingerprint',
    });
    const steps: RestoreSteps = {
      previous: null,
      copyLedger: vi.fn<RestoreSteps['copyLedger']>(),
      reapplyLedger: () => NOTHING,
    };

    const restored = await restore(target, bytes, steps);
    await recalculate(target);

    expect(restored).toStrictEqual({
      ok: true,
      value: { accountCreated: false, failedChecks: [] },
    });
    const summary = await restoreSummary(target);
    expect(summary?.counts).toStrictEqual(await countsOf(source));
    expect(summary?.counts.events).toBe(profiled.events.length);
    const key = { playerId: profiled.player.id, eventTypeId: MEDIA_STORM };
    await expect(getProfile(target, key)).resolves.toStrictEqual(await getProfile(source, key));
  });
});

describe('the texts of the restore command', () => {
  it.each([
    [['export.zip'], { kind: 'file', path: 'export.zip' }],
    [
      ['--backup', 'egoscope-backup-20261115T040000Z-weekly.bin'],
      { kind: 'backup', name: 'egoscope-backup-20261115T040000Z-weekly.bin' },
    ],
    [[], null],
    [['--backup'], null],
    [['--force'], null],
    [['export.zip', 'other.zip'], null],
    [['--backup', 'a.bin', 'b.bin'], null],
  ])('[TRV-53] reads the source of the arguments %j', (args, source) => {
    expect(sourceOf(args)).toStrictEqual(source);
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
      'Another version of Egoscope made this archive: restore it with the version that made it.',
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
