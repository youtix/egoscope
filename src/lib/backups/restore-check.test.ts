import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase, events, teams, teamSourceRefs } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertWithdrawnEventCount,
  profiledPlayer,
} from '@/lib/testing';

import { archivedTables } from './archive';
import { consistencyFailures, rowFailures } from './restore-check';

import type { CheckedArchive } from './restore-check';
import type { Database } from '@/lib/db';

// A team, and a version of a type's sheet, that no row holds.
const MISSING_TEAM = 999;
const MISSING_VERSION = 999;

/** The archive of every table, `rows` rows in the manifest of `teams` and none elsewhere, as the check reads it. */
function archiveWith(
  rows: number,
  counts: Readonly<Record<string, number>>,
  withdrawnEventCount = 0,
): CheckedArchive {
  return {
    tables: archivedTables().map((definition) => ({
      definition,
      rows: definition.name === 'teams' ? rows : 0,
    })),
    counts,
    withdrawnEventCount,
  };
}

/** Every archived table at 0 rows, but the teams at `teams`. */
const countsWith = (loaded: number): Readonly<Record<string, number>> => ({
  ...Object.fromEntries(archivedTables().map((table) => [table.name, 0])),
  teams: loaded,
});

/** The archive of no rows, as a check of a database that holds none reads it. */
const empty = (withdrawnEventCount = 0) => archiveWith(0, countsWith(0), withdrawnEventCount);

describe('rowFailures', () => {
  it('[TRV-53] finds no failure when every table holds the rows its manifest gives', () => {
    const archive = archiveWith(2, countsWith(2));

    expect(rowFailures(archive)).toStrictEqual([]);
  });

  it('[TRV-53] names each table that holds another number of rows, a table without a count holding none', () => {
    const loaded = Object.entries(countsWith(1));
    const counts = Object.fromEntries(loaded.filter(([name]) => name !== 'backups'));
    const archive = {
      ...archiveWith(2, counts),
      tables: archiveWith(2, counts).tables.map((table) =>
        table.definition.name === 'backups' ? { ...table, rows: 3 } : table,
      ),
    };

    expect(rowFailures(archive)).toStrictEqual([
      { check: 'rows', table: 'backups', expected: 3, loaded: 0 },
      { check: 'rows', table: 'teams', expected: 2, loaded: 1 },
    ]);
  });
});

describe('consistencyFailures', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
  }, DATABASE_TEST_TIMEOUT_MS);

  const check = async (archive: CheckedArchive) =>
    db.transaction(async (tx) => consistencyFailures(tx, archive));

  it('[TRV-53] passes a consistent database', async () => {
    await db.insert(teams).values({ abbreviation: 'ZZQ', name: 'Quietvale Herons' });
    await insertWithdrawnEventCount(db, 3);

    const archive = archiveWith(1, countsWith(1), 3);

    await expect(check(archive)).resolves.toStrictEqual([]);
  });

  it("[TRV-53] names a table that holds another number of rows than the manifest's, before the other checks", async () => {
    await db.insert(teams).values({ abbreviation: 'ZZQ', name: 'Quietvale Herons' });

    const archive = archiveWith(2, countsWith(1), 1);

    await expect(check(archive)).resolves.toStrictEqual([
      { check: 'rows', table: 'teams', expected: 2, loaded: 1 },
      { check: 'counter', expected: 1, counted: 0 },
    ]);
  });

  it('[TRV-53] names the foreign keys that rows break, which a load past the triggers leaves', async () => {
    const failures = await db.transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.insert(teamSourceRefs).values([
        { teamId: MISSING_TEAM, statsSource: 'sportsdataverse_espn', sourceTeamRef: 'z1' },
        { teamId: MISSING_TEAM, statsSource: 'sportsdataverse_espn', sourceTeamRef: 'z2' },
      ]);
      return consistencyFailures(tx, empty());
    });

    expect(failures).toStrictEqual([
      { check: 'foreign_key', table: 'team_source_refs', columns: ['team_id'], rows: 2 },
    ]);
  });

  it('[TRV-53] names a foreign key of several columns that a row breaks, though each of its columns but one names a row', async () => {
    const profiled = await profiledPlayer(db);

    const failures = await db.transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx
        .update(events)
        .set({ sheetVersionNumber: MISSING_VERSION })
        .where(eq(events.id, profiled.events[0]?.id ?? 0));
      return consistencyFailures(tx, empty());
    });

    expect(failures).toStrictEqual([
      {
        check: 'foreign_key',
        table: 'events',
        columns: ['sheet_event_type_id', 'sheet_version_number'],
        rows: 1,
      },
    ]);
  });

  it("[TRV-53] [CL-DSN-08] fails a counter below the backup's, and a missing one counting nothing", async () => {
    await insertWithdrawnEventCount(db, 1);
    const fresh = await createTestDatabase();
    onTestFinished(fresh.close);

    const failures = [
      await check(empty(2)),
      await fresh.db.transaction(async (tx) => consistencyFailures(tx, empty(1))),
    ];

    expect(failures).toStrictEqual([
      [{ check: 'counter', expected: 2, counted: 1 }],
      [{ check: 'counter', expected: 1, counted: 0 }],
    ]);
  });

  it('[TRV-53] names the types withdrawn as merged that name no surviving type, which no row check holds', async () => {
    const storm = await insertEventType(db);
    for (const [id, merged] of [
      ['quiet-surge', null],
      ['still-surge', null],
      ['loud-surge', storm.id],
    ] as const) {
      await insertEventType(db, {
        id,
        name: id,
        status: 'withdrawn',
        withdrawalReasonKind: 'merged_into',
        mergedIntoTypeId: merged,
      });
    }

    await expect(check(empty())).resolves.toStrictEqual([
      { check: 'merged_without_survivor', types: ['quiet-surge', 'still-surge'] },
    ]);
  });
});
