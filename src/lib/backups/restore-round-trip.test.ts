import { randomBytes, randomUUID } from 'node:crypto';

import { asc, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  accounts,
  createTestDatabase,
  parameterChanges,
  recalculationJobs,
  sessions,
} from '@/lib/db';
import { setParam } from '@/lib/params';
import { applySeed, DATABASE_TEST_TIMEOUT_MS, scenarios } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { archivedTables } from './archive';
import { exportAll } from './export';
import { restore } from './restore';

import type { ArchiveTable } from './archive';
import type { RestoreSteps } from './restore';
import type { Database, DatabaseResult } from '@/lib/db';
import type { SQL } from 'drizzle-orm';

// The databases behind `getDb()` and `getDirectDb()`, which the export reads and records in.
const harness = vi.hoisted(() => ({
  getDb: vi.fn<() => Promise<DatabaseResult>>(),
  getDirectDb: vi.fn<() => Promise<DatabaseResult>>(),
}));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  ...harness,
}));

// Tuesday 1 December 2026, 09:00 UTC: the instant of the export and of the restore.
const NOW = toEpochMs(Date.UTC(2026, 11, 1, 9));
const DAY = 86_400_000;
// A quota limit, which has no default, and what the owner enters.
const LIMIT = 'quotas.database.capacityMegabytes';
const ENTERED = 512;
// The key of the instances that the per-caller scenarios write.
const INSTANCE = '0a1b2c3d4e';
// The key of `own-request-to-edit`, which names its player as `own-request-to-do` does.
const OTHER_INSTANCE = '5f6a7b8c9d';
// The other per-caller scenarios of src/lib/testing/instances/, which `scenarios` does not hold.
const INSTANCE_SCENARIOS = [
  'own-backtest-block',
  'own-bereavement-request-to-do',
  'own-detection-journal',
  'own-journal-entries',
  'own-lot2-event-everywhere',
  'own-player-to-delete',
  'own-profiled-player',
  'own-request-to-do',
];
// The archived tables that no scenario fills, in name order: a new table joins this list, or
// a scenario that fills it makes the round trip carry its rows.
const UNFILLED_TABLES = [
  'backtest_request_events',
  'backups',
  'calendar_derivation_requests',
  'case_history_entries',
  'case_review_flags',
  'database_activity_minutes',
  'database_size_samples',
  'dedup_traces',
  'event_import_warnings',
  'event_type_status_changes',
  'fetch_queue_items',
  'import_event_outcomes',
  'import_possible_duplicates',
  'mapping_candidates',
  'notification_daily_counts',
  'player_directory_entries',
  'player_directory_teams',
  'player_indicators',
  'player_name_variants',
  'press_source_incidents',
  'quota_holds',
  'quota_usage',
  'recalculation_jobs',
  'regrouping_exits',
  'restore_report_events',
  'restore_reports',
  'scheduler_lease',
  'series',
  'stat_corrections',
  'stats_source_versions',
  'tally_exits',
  'tracked_game_results',
  'type_illustration_sources',
  'type_occurrences',
  'type_sheet_changes',
  'ui_state',
];

// Neither a previous database nor a re-application.
const STEPS: RestoreSteps = {
  previous: null,
  copyLedger: vi.fn<RestoreSteps['copyLedger']>(),
  reapplyLedger: () => ({ playersDeletedAgain: 0, eventsWithdrawnAgain: 0, eventsToCheck: [] }),
};

/** Gives `db` an account, with one open session. */
async function withAccount(db: Database): Promise<Database> {
  await db.insert(accounts).values({
    passwordHash: 'scrypt$hash',
    passwordStatus: 'chosen',
    initialPasswordFingerprint: 'scrypt$fingerprint',
  });
  await db.insert(sessions).values({
    tokenHash: randomBytes(32),
    device: 'Phone',
    lastUsedAt: new Date(NOW - DAY),
    expiresAt: new Date(NOW + DAY),
  });
  return db;
}

/** The full export of `db`, as the owner downloads it. */
async function exported(db: Database): Promise<Uint8Array> {
  harness.getDb.mockResolvedValue({ ok: true, db });
  harness.getDirectDb.mockResolvedValue({ ok: true, db });
  const download = await exportAll();
  if (!download.ok) {
    throw new Error('The export did not start.');
  }
  return new Response(download.value.body).bytes();
}

/**
 * The value of a column as Postgres writes it, so that no reading of the driver hides a
 * difference: an SQL null stays null, where the JSON value null is the text `null`. An
 * instant is cut to the millisecond, which the archive's format holds.
 */
function valueText(column: ArchiveTable['columns'][number]): SQL {
  const value = sql.identifier(column.name);
  return column.getSQLType().startsWith('timestamp')
    ? sql`date_trunc('milliseconds', ${value})::text`
    : sql`${value}::text`;
}

/** The rows of every archived table of `db`, by table. */
async function rowsByTable(db: Database): Promise<ReadonlyMap<string, readonly unknown[]>> {
  const rows = new Map<string, readonly unknown[]>();
  for (const { name, columns, key } of archivedTables()) {
    const values = columns.map((column) => sql`${column.name}::text, ${valueText(column)}`);
    const read = await db
      .select({ row: sql<unknown>`jsonb_build_object(${sql.join(values, sql.raw(', '))})` })
      .from(sql.identifier(name))
      .orderBy(...key.map((column) => asc(sql.identifier(column))));
    rows.set(
      name,
      read.map(({ row }) => row),
    );
  }
  return rows;
}

describe('the round trip of a full export', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let source: Database;
  let target: Database;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const made = await createTestDatabase();
    onTestFinished(made.close);
    const restored = await createTestDatabase();
    onTestFinished(restored.close);
    source = await withAccount(made.db);
    target = await withAccount(restored.db);
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TRV-53] [CA-TRV-16] restores a quota limit that the owner entered, into a new database and into its own: the limit had no value before, the JSON null', async () => {
    const saved = await source.transaction(async (tx) =>
      setParam(tx, { key: LIMIT, value: ENTERED, expectedVersion: 0 }),
    );
    expect(saved).toStrictEqual({ ok: true, value: { changed: true, version: 1 } });
    const archive = await exported(source);
    const restored = { ok: true, value: { accountCreated: false, failedChecks: [] } };

    for (const db of [target, source]) {
      await expect(restore(db, archive, STEPS)).resolves.toStrictEqual(restored);
      await expect(
        db
          .select({
            oldValue: sql`${parameterChanges.oldValue}::text`,
            newValue: sql`${parameterChanges.newValue}::text`,
          })
          .from(parameterChanges)
          .where(eq(parameterChanges.parameterKey, LIMIT)),
      ).resolves.toStrictEqual([{ oldValue: 'null', newValue: '512' }]);
    }
  });

  it('[TRV-53] [CA-TRV-16] brings back every row of every archived table, as the test scenarios fill them together, its instants to the millisecond', async () => {
    for (const { names, instance } of [
      { names: [...scenarios.keys(), ...INSTANCE_SCENARIOS], instance: INSTANCE },
      { names: ['own-request-to-edit'], instance: OTHER_INSTANCE },
    ]) {
      const seeded = await applySeed(source, { scenarios: names, instance });
      expect(seeded).toMatchObject({ ok: true, value: { applied: names } });
    }
    const seededRows = await rowsByTable(source);
    const unfilled = [...seededRows].filter(([, rows]) => rows.length === 0).map(([name]) => name);
    expect(unfilled.toSorted((left, right) => left.localeCompare(right, 'en'))).toStrictEqual(
      UNFILLED_TABLES,
    );
    // The two types of list that no scenario fills: of uuids and of integers.
    await source.insert(recalculationJobs).values({
      scope: 'statistics_update',
      cause: 'new_cases',
      playerIds: [randomUUID(), randomUUID()],
      gameIds: [3, 1, 2],
    });
    const expected = await rowsByTable(source);

    const restored = await restore(target, await exported(source), STEPS);

    expect(restored).toStrictEqual({
      ok: true,
      value: { accountCreated: false, failedChecks: [] },
    });
    // The restore adds its own report, the only row that the source does not hold.
    await expect(rowsByTable(target)).resolves.toStrictEqual(
      new Map([...expected, ['restore_reports', [expect.any(Object)]]]),
    );
  });
});
