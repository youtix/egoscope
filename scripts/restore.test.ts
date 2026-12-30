import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { backupStorage, createFakeBackupStorage } from '@/lib/backup-storage';
import { exportAll, restoreSummary, runBackup } from '@/lib/backups';
import {
  accounts,
  cases,
  createTestDatabase,
  createTestDatabaseAt,
  deletedPlayerEntries,
  events,
  followedPlayers,
  imports,
  restoreReports,
  teams,
  withdrawalFingerprints,
  withdrawnEventCounter,
} from '@/lib/db';
import { parseServerEnv, readServerEnv } from '@/lib/env';
import { getProfile, processRecalculationJobs, requestFullRecalculation } from '@/lib/sensitivity';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertDeletedPlayerEntry,
  insertPlayer,
  insertWithdrawalFingerprint,
  insertWithdrawnEventCount,
  MEDIA_STORM,
  profiledPlayer,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { main, restoreFrom, sourceOf, stepsOf } from './restore';

import type { Source } from './restore';
import type { RestoreSteps } from '@/lib/backups';
import type { Database, DatabaseResult, MigrationResult } from '@/lib/db';
import type { StatsSourceAccess } from '@/lib/stats-source';

// The databases behind `getDb()` and `getDirectDb()`, which the export and the command read,
// the previous database of the command, and the migration of its target.
const harness = vi.hoisted(() => ({
  getDb: vi.fn<() => Promise<DatabaseResult>>(),
  getDirectDb: vi.fn<() => Promise<DatabaseResult>>(),
  getPreviousDirectDb: vi.fn<() => Promise<DatabaseResult>>(),
  migrateDatabase: vi.fn<() => Promise<MigrationResult>>(),
}));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  ...harness,
}));

// The summary that the command reads once the restore is committed.
vi.mock(import('@/lib/backups'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, restoreSummary: vi.fn(original.restoreSummary) };
});

// The configuration that the account reads, and the storage that a backup is downloaded from.
vi.mock(import('@/lib/env'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, readServerEnv: vi.fn(original.readServerEnv) };
});
vi.mock(import('@/lib/backup-storage'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, backupStorage: vi.fn(original.backupStorage) };
});

// The file that the command reads, which a test makes fail without a code.
vi.mock(import('node:fs/promises'), { spy: true });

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
// The connection strings of a target at that port.
const REFUSED_TARGET = { DATABASE_URL: REFUSED_URL, DATABASE_URL_UNPOOLED: REFUSED_URL };
const NOT_CONFIGURED = { ok: false, error: { kind: 'database-not-configured' } } as const;
// A backup of the storage, its size limit, and the bounds of the calls to it.
const NAME = 'egoscope-backup-20261201T090000Z-manual.bin';
const MAX_FILE_BYTES = 1_000_000;
const CONTEXT = { deadline: LATER, signal: new AbortController().signal };
// The end of the ten minutes that the command gives the download of a backup.
const DOWNLOAD_DEADLINE = toEpochMs(T + 600_000);
// A backup key of 32 bytes in base64, as the deployment configuration holds it.
const KEYED = { BACKUP_ENCRYPTION_KEY: Buffer.alloc(32, 5).toString('base64') };
// The lines that every restore of an empty full export of T prints first.
const RESTORED_EMPTY = [
  'Restored the full export of 2026-12-01T09:00:00.000Z: 0 players, 0 events, 0 cases, 0 research results.',
  'Players deleted again: 0. Events withdrawn again: 0.',
  'Changes made after 2026-12-01T09:00:00.000Z — imports, corrections, dismissals, requalifications, settings — are lost.',
];
const LEDGER_LEFT_BEHIND =
  'The withdrawal ledger could not be carried over: events withdrawn after 2026-12-01T09:00:00.000Z may be back and must be withdrawn again.';
const NEXT_STEP =
  'Next step: run the installation check of the status screen, which rewrites the wake plan.';
const USAGE =
  'Usage: bun --no-env-file --tsconfig-override=tsconfig.commands.json scripts/restore.ts <file> | --backup <name>';

type Outcome = Readonly<{ status: number | null; lines: readonly string[] }>;

/**
 * Runs the command as a developer does, with these variables beside the environment of the
 * test, where every variable of the server environment starts unset (vitest.config.ts).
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

/** What `restoreFrom` printed, line by line, to the standard output and to the error output. */
function printed() {
  const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  return () => ({
    info: info.mock.calls.map(([line]: unknown[]) => line),
    error: error.mock.calls.map(([line]: unknown[]) => line),
  });
}

/** The exit status and the output of a command that restores nothing and says `line`. */
const refusalOf = (line: string) => [1, { info: [], error: [`✖ restore: ${line}`] }];

/** What the command restores from `source`, a full export, with `steps`. */
const restoring = (source: Source, steps = stepsOf(null)) => ({ source, key: null, steps });

/** A target that holds an account already, as the current database of an installation does. */
async function withAccount(db: Database): Promise<Database> {
  await db.insert(accounts).values({
    passwordHash: 'scrypt$hash',
    passwordStatus: 'chosen',
    initialPasswordFingerprint: 'scrypt$fingerprint',
  });
  return db;
}

/** The withdrawal ledger of `db`: its entries with their instants, and its counter. */
const ledgerOf = async (db: Database) => ({
  fingerprints: await db
    .select({
      fingerprint: withdrawalFingerprints.fingerprint,
      at: withdrawalFingerprints.createdAt,
    })
    .from(withdrawalFingerprints),
  deletedPlayers: await db
    .select({ fingerprint: deletedPlayerEntries.fingerprint, at: deletedPlayerEntries.createdAt })
    .from(deletedPlayerEntries),
  counter: await db.select({ value: withdrawnEventCounter.value }).from(withdrawnEventCounter),
});

/**
 * Gives `main` the target `target`, which holds this version's structure, and an environment
 * of these variables beside both connection strings, with no previous database.
 */
function commandInto(target: Database, variables: Readonly<Record<string, string>> = {}): void {
  vi.mocked(readServerEnv).mockReturnValue(
    parseServerEnv({ ...process.env, ...REFUSED_TARGET, ...variables }),
  );
  harness.getDirectDb.mockResolvedValue({ ok: true, db: target });
  harness.getPreviousDirectDb.mockResolvedValue(NOT_CONFIGURED);
}

/** A connection refused, as the driver reports it, with the host and the password in its message. */
const refused = () =>
  Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:2 hunter2-value'), {
    code: 'ECONNREFUSED',
  });

/** A new database of the test's own. */
async function freshDatabase(): Promise<Database> {
  const created = await createTestDatabase();
  onTestFinished(created.close);
  return created.db;
}

/** Gives `main` a new target that no migration has reached, and its migration. */
async function commandIntoNew(variables: Readonly<Record<string, string>>): Promise<Database> {
  const created = await createTestDatabaseAt(0);
  onTestFinished(created.close);
  commandInto(created.db, variables);
  harness.migrateDatabase.mockImplementation(async () => {
    await created.migrate();
    return { ok: true };
  });
  return created.db;
}

describe('the restore command', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    // Every double starts afresh, its own implementation or none, so that each test sets what it reads.
    vi.resetAllMocks();
    onTestFinished(installFakeClock(fixedClock(T)));
  });

  it('[TRV-53] names its usage when its arguments name no file', () => {
    const { status, lines } = run([]);

    expect(status).toBe(1);
    expect(lines).toContain(USAGE);
  });

  it('[TRV-53] [TRV-64] names the variables of an invalid environment, and restores nothing', () => {
    const { status, lines } = run([fileOf('')], { LOG_LEVEL: 'INFO' });

    expect(status).toBe(1);
    expect(lines).toContain('✖ restore: the server environment is invalid: LOG_LEVEL.');
    expect(lines).not.toContain(USAGE);
  });

  it.each([
    ['without any connection string', {}],
    ['with the direct one alone', { DATABASE_URL_UNPOOLED: REFUSED_URL }],
    ['with the pooled one alone', { DATABASE_URL: REFUSED_URL }],
  ])(
    '[TRV-53] [TRV-64] refuses to run %s, where the application would take a database in memory, and restores nothing',
    async (_what, variables) => {
      const file = fileOf(await exported(await freshDatabase()));

      const { status, lines } = run([file], { INITIAL_PASSWORD: INITIAL, ...variables });

      expect(status).toBe(1);
      expect(lines).toContain(
        '✖ restore: no target database: set DATABASE_URL and DATABASE_URL_UNPOOLED to the connection strings of the database to restore into. Nothing was restored.',
      );
      expect(lines.join('\n')).not.toMatch(/Restored|127\.0\.0\.1|hunter2-value/u);
    },
  );

  it('[TRV-53] [CL-TRV-06] refuses to run without FINGERPRINT_KEY, which the withdrawal ledger needs, and leaves a new target empty', async () => {
    const source = await freshDatabase();
    await insertPlayer(source);
    const file = fileOf(await exported(source));
    await commandIntoNew({ INITIAL_PASSWORD: INITIAL, FINGERPRINT_KEY: '' });
    const output = printed();

    const status = await main([file]);

    expect([status, output()]).toStrictEqual(
      refusalOf(
        'FINGERPRINT_KEY is not set: set it to the value that the installation uses, by which the restore finds what the withdrawal ledger says to erase again. Nothing was restored.',
      ),
    );
    expect(harness.migrateDatabase).not.toHaveBeenCalled();
  });

  it('[TRV-53] [TRV-64] stops on a target it cannot reach, and never names its host nor its password', async () => {
    const file = fileOf(await exported(await freshDatabase()));

    const { status, lines } = run([file], { INITIAL_PASSWORD: INITIAL, ...REFUSED_TARGET });

    expect(status).toBe(1);
    expect(lines).toContain(
      '✖ restore: the target database could not be read (ECONNREFUSED): nothing was restored.',
    );
    expect(lines.join('\n')).not.toMatch(/127\.0\.0\.1|hunter2-value/u);
  });

  it('[TRV-53] [CA-TRV-16] [CL-TRV-04] restores a backup into an empty database under the key of its environment, and nothing without it: the same counts and, recalculated, the same profile', async () => {
    const storage = createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES });
    vi.mocked(backupStorage).mockReturnValue(storage);
    const source = await freshDatabase();
    const profiled = await profiledPlayer(source);
    await recalculate(source);
    commandInto(source, KEYED);
    const made = await runBackup(source, { kind: 'manual', storage, context: CONTEXT });
    const target = await freshDatabase();
    const output = printed();

    commandInto(target, { INITIAL_PASSWORD: INITIAL });
    const withoutKey = await main(['--backup', NAME]);
    const reports = await target.select().from(restoreReports);
    commandInto(target, { ...KEYED, INITIAL_PASSWORD: INITIAL });
    const withKey = await main(['--backup', NAME]);
    await recalculate(target);
    expect(harness.migrateDatabase).not.toHaveBeenCalled();

    const counts = await countsOf(source);
    expect(counts.events).toBe(profiled.events.length);
    expect([made.ok, withoutKey, reports, withKey, output()]).toStrictEqual([
      true,
      1,
      [],
      0,
      {
        info: [
          `Restored the backup of 2026-12-01T09:00:00.000Z: ${String(counts.players)} players, ${String(counts.events)} events, ${String(counts.cases)} cases, ${String(counts.researchResults)} research results.`,
          ...RESTORED_EMPTY.slice(1),
          LEDGER_LEFT_BEHIND,
          'The consistency check passed.',
          'The target had no account: log in with INITIAL_PASSWORD, then choose a new password.',
          NEXT_STEP,
        ],
        error: [
          '✖ restore: This file is a backup, which needs BACKUP_ENCRYPTION_KEY: set it to the key the backup was made with.',
        ],
      },
    ]);
    const key = { playerId: profiled.player.id, eventTypeId: MEDIA_STORM };
    await expect(getProfile(target, key)).resolves.toStrictEqual(await getProfile(source, key));
  });

  it('[TRV-53] [CL-TRV-05] refuses a target without an account that no INITIAL_PASSWORD can create, and restores nothing', async () => {
    const file = fileOf(await exported(await freshDatabase()));
    const target = await freshDatabase();
    commandInto(target);
    const output = printed();

    const status = await main([file]);

    expect([status, output()]).toStrictEqual(
      refusalOf(
        'The target database has no account: set INITIAL_PASSWORD, from which the restore creates it. Nothing was restored.',
      ),
    );
    await expect(target.select().from(restoreReports)).resolves.toStrictEqual([]);
    await expect(target.select().from(accounts)).resolves.toStrictEqual([]);
  });

  it('[TRV-53] [CL-TRV-19] restores nothing into a target that a later version has migrated, whose rows and columns it does not know', async () => {
    const file = fileOf(await exported(await freshDatabase()));
    const target = await withAccount(await freshDatabase());
    await target.insert(teams).values({ abbreviation: 'ZZQ', name: 'Quietvale Herons' });
    await target.execute(sql`alter table teams add column zone text`);
    await target.execute(sql`update teams set zone = 'east'`);
    await target.execute(
      sql`insert into drizzle.__drizzle_migrations (hash, created_at)
        select 'later', max(created_at) + 1 from drizzle.__drizzle_migrations`,
    );
    commandInto(target);
    const output = printed();

    const status = await main([file]);

    expect([status, output()]).toStrictEqual(
      refusalOf(
        'the target database holds the structure of a later version: restore into a new empty database, which no version has migrated yet, with PREVIOUS_DATABASE_URL_UNPOOLED set to the database that the installation leaves, or run the command with the version deployed. Nothing was restored.',
      ),
    );
    await expect(target.$count(teams, sql`zone = 'east'`)).resolves.toBe(1);
    await expect(target.select().from(restoreReports)).resolves.toStrictEqual([]);
  });

  it('[TRV-53] [CL-TRV-06] keeps a restore whose consistency check fails, prints each failed check and exits with 1', async () => {
    const source = await freshDatabase();
    await insertWithdrawnEventCount(source, 3);
    const file = fileOf(await exported(source));
    const target = await withAccount(await freshDatabase());
    const output = printed();

    const nothing = { playersDeletedAgain: 0, eventsWithdrawnAgain: 0, eventsToCheck: [] };
    const steps = { ...stepsOf(null), reapplyLedger: () => nothing };
    const status = await restoreFrom(target, restoring({ kind: 'file', path: file }, steps));

    expect([status, output()]).toStrictEqual([
      1,
      {
        info: [...RESTORED_EMPTY, 'The consistency check failed: the restore is kept.', NEXT_STEP],
        error: ["✖ The withdrawn-events counter is 0, below the backup's 3."],
      },
    ]);
    await expect(
      target.select({ passed: restoreReports.consistencyCheckPassed }).from(restoreReports),
    ).resolves.toStrictEqual([{ passed: false }]);
  });

  it('[TRV-53] downloads a backup by its name from the backup storage, and names a name that it does not hold', async () => {
    const storage = createFakeBackupStorage({ maxFileBytes: MAX_FILE_BYTES });
    vi.mocked(backupStorage).mockReturnValue(storage);
    await storage.ensureContainer(CONTEXT);
    const download = vi.spyOn(storage, 'download');
    const target = await withAccount(await freshDatabase());
    const output = printed();

    const missing = await restoreFrom(target, restoring({ kind: 'backup', name: NAME }));
    await storage.upload(NAME, await exported(await freshDatabase()), CONTEXT);
    const found = await restoreFrom(target, restoring({ kind: 'backup', name: NAME }));

    expect([missing, found]).toStrictEqual([1, 0]);
    expect(download.mock.calls.map(([, context]) => context.deadline)).toStrictEqual([
      DOWNLOAD_DEADLINE,
    ]);
    expect(output()).toStrictEqual({
      info: [...RESTORED_EMPTY, 'The consistency check passed.', NEXT_STEP],
      error: [
        `✖ restore: The backup storage holds no complete backup named ${NAME}: give the name of a backup that the storage lists.`,
      ],
    });
  });

  it.each([
    [
      'ECONNREFUSED',
      new Error('Failed query: select from withdrawal_fingerprints', { cause: refused() }),
    ],
    ['unexpected', new Error('Lost the previous database at 127.0.0.1:2 with hunter2-value')],
  ])(
    '[TRV-53] [TRV-64] stops (%s) on a previous database that fails, keeps nothing and never names its host nor its password',
    async (code, failure) => {
      const target = await withAccount(await freshDatabase());
      const file = fileOf(await exported(await freshDatabase()));
      const copyLedger = vi.fn<RestoreSteps['copyLedger']>().mockRejectedValue(failure);
      const output = printed();

      const steps = { ...stepsOf(await freshDatabase()), copyLedger };
      const status = await restoreFrom(target, restoring({ kind: 'file', path: file }, steps));

      expect([status, output()]).toStrictEqual(
        refusalOf(
          `the restore stopped (${code}); its transaction keeps all of it or none of it: run the command again.`,
        ),
      );
      await expect(target.select().from(restoreReports)).resolves.toStrictEqual([]);
    },
  );

  it('[TRV-53] [CL-TRV-06] stops on a previous database without the withdrawal ledger, such as an empty one, and keeps nothing', async () => {
    const target = await withAccount(await freshDatabase());
    const file = fileOf(await exported(await freshDatabase()));
    const empty = await createTestDatabaseAt(0);
    onTestFinished(empty.close);
    const output = printed();

    const steps = stepsOf(empty.db);
    const status = await restoreFrom(target, restoring({ kind: 'file', path: file }, steps));

    expect([status, output()]).toStrictEqual(
      refusalOf(
        'the restore stopped (42P01): the previous database does not hold the withdrawal ledger as this version reads it. Set PREVIOUS_DATABASE_URL_UNPOOLED to the database that the installation leaves, or unset it to restore without its ledger. Nothing was restored.',
      ),
    );
    await expect(target.select().from(restoreReports)).resolves.toStrictEqual([]);
  });

  it.each([
    ['given, from which it carries the ledger over first', true, sql`select 1`],
    [
      'given, whose teams a later version renamed, from which it carries the ledger over all the same',
      true,
      sql`alter table teams rename to clubs`,
    ],
    ['not configured, which leaves the ledger behind', false, sql`select 1`],
  ])(
    '[TRV-53] [CL-TRV-06] [CL-DSN-08] restores into the target of its environment, new and empty, which it migrates first, the previous database %s',
    async (_what, given, restructure) => {
      const source = await freshDatabase();
      const deletedSince = await insertPlayer(source);
      const file = fileOf(await exported(source));
      const previous = await freshDatabase();
      await insertWithdrawalFingerprint(previous, {
        playerId: 'player-a',
        eventTypeId: MEDIA_STORM,
        reference: T,
      });
      await insertDeletedPlayerEntry(previous, deletedSince.id);
      await insertWithdrawnEventCount(previous, 3);
      await previous.execute(restructure);
      const target = await commandIntoNew({ INITIAL_PASSWORD: INITIAL });
      harness.getPreviousDirectDb.mockResolvedValue(
        given ? { ok: true, db: previous } : NOT_CONFIGURED,
      );
      const output = printed();

      const status = await main([file]);

      expect([status, output()]).toStrictEqual([
        0,
        {
          info: [
            'Restored the full export of 2026-12-01T09:00:00.000Z: 1 players, 0 events, 0 cases, 0 research results.',
            `Players deleted again: ${given ? '1' : '0'}. Events withdrawn again: 0.`,
            ...RESTORED_EMPTY.slice(2),
            ...(given ? [] : [LEDGER_LEFT_BEHIND]),
            'The consistency check passed.',
            'The target had no account: log in with INITIAL_PASSWORD, then choose a new password.',
            NEXT_STEP,
          ],
          error: [],
        },
      ]);
      const ledger = await ledgerOf(target);
      const counterAlone = { fingerprints: [], deletedPlayers: [], counter: [{ value: 0 }] };
      expect(ledger).toStrictEqual(given ? await ledgerOf(previous) : counterAlone);
      expect(ledger.counter).toStrictEqual([{ value: given ? 3 : 0 }]);
      await expect(target.$count(followedPlayers)).resolves.toBe(given ? 0 : 1);
    },
  );

  it.each([
    ['ENOENT', () => undefined],
    ['unreadable', () => vi.mocked(readFile).mockRejectedValueOnce(new Error('No such file'))],
  ])('[TRV-53] names a file that it cannot read (%s), and restores nothing', async (code, fail) => {
    const target = await withAccount(await freshDatabase());
    const missing = path.join(path.dirname(fileOf('')), 'missing.zip');
    fail();
    const output = printed();

    const status = await restoreFrom(target, restoring({ kind: 'file', path: missing }));

    expect([status, output()]).toStrictEqual(
      refusalOf(
        `The file ${missing} cannot be read (${code}): give the path of an export or a backup.`,
      ),
    );
    await expect(target.select().from(restoreReports)).resolves.toStrictEqual([]);
  });

  it.each([
    ['ECONNREFUSED', () => vi.mocked(restoreSummary).mockRejectedValueOnce(refused())],
    ['unexpected', () => vi.mocked(restoreSummary).mockResolvedValueOnce(null)],
  ])(
    '[TRV-53] [TRV-64] says that a restore whose summary cannot be read (%s) after its commit is kept, and not to run it again',
    async (code, fail) => {
      const target = await withAccount(await freshDatabase());
      const file = fileOf(await exported(await freshDatabase()));
      fail();
      const output = printed();

      const status = await restoreFrom(target, restoring({ kind: 'file', path: file }));

      expect([status, output()]).toStrictEqual(
        refusalOf(
          `the restore is kept, but its summary could not be read (${code}): do not run the command again; run the installation check of the status screen.`,
        ),
      );
      await expect(
        target.select({ passed: restoreReports.consistencyCheckPassed }).from(restoreReports),
      ).resolves.toStrictEqual([{ passed: true }]);
    },
  );
});

describe('the arguments of the restore command', () => {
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
});
