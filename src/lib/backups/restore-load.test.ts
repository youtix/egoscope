import { randomBytes, randomUUID } from 'node:crypto';

import { asc, eq, sql } from 'drizzle-orm';
import { integer, jsonb, pgTable, text } from 'drizzle-orm/pg-core';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  accounts,
  createTestDatabase,
  createTestDatabaseAt,
  parameterChanges,
  recalculationJobs,
  sequenceCounters,
  sessions,
  taskRuns,
  teams,
  withdrawnEventCounter,
} from '@/lib/db';
import { setParam } from '@/lib/params';
import {
  applySeed,
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertWithdrawnEventCount,
  scenarios,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { archivedTables, archiveTableOf } from './archive';
import { exportAll } from './export';
import { restore } from './restore';
import {
  clearTables,
  continueNumbers,
  issuedNumbers,
  loadTables,
  tableCounts,
} from './restore-load';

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
      .from(sql`${sql.identifier(name)}`)
      .orderBy(...key.map((column) => asc(sql.identifier(column))));
    rows.set(
      name,
      read.map(({ row }) => row),
    );
  }
  return rows;
}

const DUE_AT = new Date(toEpochMs(Date.UTC(2026, 10, 30, 9)));

/** The numbers of `pairs` by name, as the database names its tables and counters. */
const named = (...pairs: readonly (readonly [string, number])[]) => Object.fromEntries(pairs);

/** Moves the identity sequence of `table` to `value`, as rows erased since leave it. */
async function issued(db: Database, table: string, value: number): Promise<void> {
  await db.execute(sql`select setval(pg_get_serial_sequence(${table}, 'id'), ${value})`);
}

/** The identifier that the identity sequence of `table` in `db` issues next. */
async function nextId(db: Database, table: string): Promise<number | undefined> {
  const [next] = await db
    .select({ id: sql<number>`nextval(pg_get_serial_sequence(${table}, 'id'))`.mapWith(Number) })
    .from(sql`(select 1) as one`);
  return next?.id;
}

describe('the JSON columns of the archive', () => {
  it('[TRV-53] take no SQL null, which the archive could not tell from the JSON value null', () => {
    const nullable = archivedTables().flatMap(({ name, columns }) =>
      columns
        .filter((column) => column.getSQLType().startsWith('json') && !column.notNull)
        .map((column) => `${name}.${column.name}`),
    );

    expect(
      nullable,
      'The archive writes the SQL null and the JSON value null alike, and a restore loads null as the JSON value in a column that is not nullable. Decide first how the archive writes each of the two in these columns, and how loadTables reads them back.',
    ).toStrictEqual([]);
  });
});

describe('the load of a restore', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TRV-53] empties every archived table, a self-reference and a merge included, and keeps the account and the ledger', async () => {
    const storm = await insertEventType(db);
    await insertEventType(db, {
      id: 'quiet-surge',
      name: 'Quiet surge',
      status: 'withdrawn',
      withdrawalReasonKind: 'merged_into',
      mergedIntoTypeId: storm.id,
    });
    const [parent] = await db
      .insert(taskRuns)
      .values({ taskKey: 'purge', trigger: 'on_demand', dueAt: DUE_AT })
      .returning({ id: taskRuns.id });
    await db.insert(taskRuns).values({
      taskKey: 'recalculation',
      trigger: 'on_demand',
      dueAt: DUE_AT,
      parentRunId: parent?.id,
    });
    await db.insert(accounts).values({
      passwordHash: 'scrypt$hash',
      passwordStatus: 'chosen',
      initialPasswordFingerprint: 'scrypt$fingerprint',
    });
    await insertWithdrawnEventCount(db, 2);
    const tables = archivedTables();

    const counts = await db.transaction(async (tx) => {
      await clearTables(tx, tables);
      return tableCounts(tx, tables);
    });

    expect(counts).toStrictEqual(Object.fromEntries(tables.map((table) => [table.name, 0])));
    await expect(db.select({ id: accounts.id }).from(accounts)).resolves.toStrictEqual([{ id: 1 }]);
    await expect(
      db.select({ value: withdrawnEventCounter.value }).from(withdrawnEventCounter),
    ).resolves.toStrictEqual([{ value: 2 }]);
  });

  it('[TRV-53] gives the JSON value null to a JSON column that takes no SQL null, and to no other column', async () => {
    const notes = pgTable('notes', {
      id: integer('id').primaryKey(),
      before: jsonb('before').notNull(),
      after: jsonb('after'),
      label: text('label'),
    });
    await db.execute(
      sql`create table notes (id integer primary key, before jsonb not null, after jsonb, label text)`,
    );
    const lines = [
      '{"id":1,"before":null,"after":null,"label":null}',
      '{"id":2,"before":{"limit":null},"after":[null],"label":"null"}',
    ];
    async function* batches() {
      await Promise.resolve();
      yield lines;
    }

    await db.transaction(async (tx) =>
      loadTables(tx, [{ definition: archiveTableOf(notes, []), rows: 2, batches }]),
    );

    await expect(
      db
        .select({
          before: sql`${notes.before}::text`,
          after: sql`${notes.after}::text`,
          label: notes.label,
        })
        .from(notes)
        .orderBy(asc(notes.id)),
    ).resolves.toStrictEqual([
      { before: 'null', after: null, label: null },
      { before: '{"limit": null}', after: '[null]', label: 'null' },
    ]);
  });

  it('[TRV-53] counts the rows of each table', async () => {
    await db.insert(teams).values([
      { abbreviation: 'ZZQ', name: 'Quietvale Herons' },
      { abbreviation: 'ZNX', name: 'Northgate Lynxes' },
    ]);
    const tables = archivedTables().filter((table) =>
      ['event_types', 'teams'].includes(table.name),
    );

    const counts = await db.transaction(async (tx) => tableCounts(tx, tables));

    expect(counts).toStrictEqual(named(['event_types', 0], ['teams', 2]));
  });

  it('[TRV-53] [CL-TRV-06] reads the numbers a database issued: its counters, and its identity sequences, 0 for one that issued none', async () => {
    await db.insert(sequenceCounters).values({ name: 'import_sequence', lastValue: 6 });
    await issued(db, 'teams', 4);

    const numbers = await db.transaction(async (tx) => issuedNumbers(tx));

    expect(numbers.counters).toStrictEqual(named(['import_sequence', 6]));
    expect([numbers.identities['teams'], numbers.identities['backups']]).toStrictEqual([4, 0]);
    expect(Object.keys(numbers.identities)).not.toContain('followed_players');
  });

  it.each([
    [
      'without a table renamed or moved to another schema, nor one whose identifier was renamed',
      [
        sql`alter table teams rename to clubs`,
        sql`alter table backups rename column id to number`,
        sql`create schema former`,
        sql`alter table events set schema former`,
      ],
      { counters: named(['import_sequence', 6]), missing: ['backups', 'events', 'teams'] },
    ],
    [
      'and no counter once their table is dropped',
      [sql`drop table sequence_counters`],
      { counters: {}, missing: [] },
    ],
    [
      'and no counter once their name is renamed',
      [sql`alter table sequence_counters rename column name to label`],
      { counters: {}, missing: [] },
    ],
    [
      'and no counter once their value is renamed',
      [sql`alter table sequence_counters rename column last_value to reached`],
      { counters: {}, missing: [] },
    ],
  ])(
    '[TRV-53] [CL-TRV-06] reads the numbers of a database that another version restructured, %s',
    async (_what, restructure, { counters, missing }) => {
      const all = await db.transaction(async (tx) => issuedNumbers(tx));
      const kept = Object.entries(all.identities).filter(([name]) => !missing.includes(name));
      await db.insert(sequenceCounters).values({ name: 'import_sequence', lastValue: 6 });
      await issued(db, 'imports', 3);
      for (const change of restructure) {
        await db.execute(change);
      }

      await expect(db.transaction(async (tx) => issuedNumbers(tx))).resolves.toStrictEqual({
        counters,
        identities: { ...Object.fromEntries(kept), imports: 3 },
      });
    },
  );

  it('[TRV-53] [CL-TRV-06] reads no number of a database that holds none of the tables', async () => {
    const empty = await createTestDatabaseAt(0);
    onTestFinished(empty.close);

    await expect(empty.db.transaction(async (tx) => issuedNumbers(tx))).resolves.toStrictEqual({
      counters: {},
      identities: {},
    });
  });

  it("[TRV-53] [CL-TRV-06] continues each counter and identity sequence from the largest of the values kept and the backup's", async () => {
    // The counters that the load wrote, the backup's.
    await db.insert(sequenceCounters).values([
      { name: 'import_sequence', lastValue: 8 },
      { name: 'request_reference_2026', lastValue: 9 },
    ]);
    const kept = [
      {
        counters: named(['import_sequence', 3], ['request_reference_2026', 12]),
        identities: { teams: 5, backups: 2 },
      },
      {
        counters: named(['import_sequence', 7], ['request_reference_2025', 1]),
        identities: { teams: 2 },
      },
    ];
    const backup = named(['teams', 4], ['task_runs', 8]);

    await db.transaction(async (tx) => continueNumbers(tx, kept, backup));

    await expect(
      db
        .select({ name: sequenceCounters.name, value: sequenceCounters.lastValue })
        .from(sequenceCounters)
        .orderBy(asc(sequenceCounters.name)),
    ).resolves.toStrictEqual([
      { name: 'import_sequence', value: 8 },
      { name: 'request_reference_2025', value: 1 },
      { name: 'request_reference_2026', value: 12 },
    ]);
    const next = [
      await nextId(db, 'teams'),
      await nextId(db, 'backups'),
      await nextId(db, 'task_runs'),
      await nextId(db, 'imports'),
    ];
    expect(next).toStrictEqual([6, 3, 9, 1]);
  });

  it('[TRV-53] [CL-TRV-06] leaves the counters alone when no database kept any', async () => {
    await db.insert(sequenceCounters).values({ name: 'import_sequence', lastValue: 5 });

    await db.transaction(async (tx) => continueNumbers(tx, [], {}));

    await expect(
      db.select({ value: sequenceCounters.lastValue }).from(sequenceCounters),
    ).resolves.toStrictEqual([{ value: 5 }]);
    await expect(nextId(db, 'teams')).resolves.toBe(1);
  });
});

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
