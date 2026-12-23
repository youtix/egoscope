import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { err, ok } from '@/lib/result';

import { getDb, getDirectDb } from './database';
import { migrateDatabase } from './migrate-database';
import { sequenceCounters } from './schema';
import { serveTestDatabase } from './served-test-database';
import { createTestDatabase, DATABASE_TEST_TIMEOUT_MS } from './test-database';
import { transaction } from './transaction';

import type { TestDatabase } from './test-database';
import type { Transaction } from './transaction';

// The key of the registry, read as vitest.database-guard.ts reads it.
const REGISTRY = Symbol.for('egoscope.db.opened-databases');
const REFUSAL = { kind: 'out_of_bounds' } as const;

/** What the registry holds now. */
function registry(): unknown {
  return Reflect.get(globalThis, REGISTRY);
}

/** Writes one counter in `tx`, as a service's own write. */
async function writeCounter(tx: Transaction): Promise<void> {
  await tx.insert(sequenceCounters).values({ name: 'import_sequence', lastValue: 1 });
}

describe('serveTestDatabase', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let database: TestDatabase;

  beforeEach(async () => {
    database = await createTestDatabase();
    return database.close;
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The counters that the test's own database holds, read without the registry. */
  async function storedCounters(): Promise<readonly string[]> {
    const rows = await database.db.select({ name: sequenceCounters.name }).from(sequenceCounters);
    return rows.map((row) => row.name);
  }

  it('[TRV-14] serves the database to getDb() and to getDirectDb()', async () => {
    onTestFinished(serveTestDatabase(database));

    const pooled = await getDb();
    const direct = await getDirectDb();

    expect(pooled).toStrictEqual({ ok: true, db: database.db });
    expect(pooled.ok && pooled.db).toBe(database.db);
    expect(direct.ok && direct.db).toBe(database.db);
  });

  it('[TRV-14] runs a transaction() on it, which commits the writes of work that succeeds', async () => {
    onTestFinished(serveTestDatabase(database));

    const result = await transaction(async (tx) => {
      await writeCounter(tx);
      return ok('saved');
    });

    expect(result).toStrictEqual({ ok: true, value: 'saved' });
    await expect(storedCounters()).resolves.toStrictEqual(['import_sequence']);
  });

  it('[TRV-14] rolls back a transaction() on it whose work returns a failure', async () => {
    onTestFinished(serveTestDatabase(database));

    const result = await transaction(async (tx) => {
      await writeCounter(tx);
      return err(REFUSAL);
    });

    expect(result).toStrictEqual({ ok: false, error: REFUSAL });
    await expect(storedCounters()).resolves.toStrictEqual([]);
  });

  it('[TRV-14] rolls back a transaction() on it whose work throws', async () => {
    onTestFinished(serveTestDatabase(database));

    const work = transaction(async (tx) => {
      await writeCounter(tx);
      throw new Error('The work failed');
    });

    await expect(work).rejects.toThrow('The work failed');
    await expect(storedCounters()).resolves.toStrictEqual([]);
  });

  it('[TRV-14] serves migrateDatabase(), which finds every migration applied', async () => {
    onTestFinished(serveTestDatabase(database));

    await expect(migrateDatabase()).resolves.toStrictEqual({ ok: true });
  });

  it('[TRV-14] holds one entry in the registry while it serves, so that a test that never restores fails its file', () => {
    onTestFinished(serveTestDatabase(database));

    const served = registry();

    expect(served).toBeInstanceOf(Map);
    expect(served).toHaveProperty('size', 1);
  });

  it('[TRV-14] leaves no registry after restore when there was none before', () => {
    expect(Reflect.has(globalThis, REGISTRY)).toBe(false);
    const restore = serveTestDatabase(database);
    onTestFinished(restore);

    restore();

    expect(Reflect.has(globalThis, REGISTRY)).toBe(false);
  });

  it('[TRV-14] puts back the registry that there was before', () => {
    const before = new Map();
    vi.stubGlobal(REGISTRY, before);
    const restore = serveTestDatabase(database);
    onTestFinished(restore);
    expect(registry()).not.toBe(before);

    restore();

    expect(registry()).toBe(before);
  });

  it('[TRV-14] keeps a registry that was set to undefined, as a fresh server process plays it', () => {
    vi.stubGlobal(REGISTRY, undefined);
    const restore = serveTestDatabase(database);
    onTestFinished(restore);

    restore();

    expect(Reflect.has(globalThis, REGISTRY)).toBe(true);
    expect(registry()).toBeUndefined();
  });

  it('[TRV-14] changes nothing on a second restore', () => {
    const restore = serveTestDatabase(database);
    onTestFinished(restore);
    restore();
    const later = new Map();
    vi.stubGlobal(REGISTRY, later);

    restore();

    expect(registry()).toBe(later);
  });

  it('[TRV-14] refuses a second database while one is served, and serves it after the first is restored', async () => {
    const other = await createTestDatabase();
    onTestFinished(other.close);
    const restore = serveTestDatabase(database);
    onTestFinished(restore);

    expect(() => serveTestDatabase(other)).toThrow(
      new Error('A test serves one database: restore the first before serving another.'),
    );
    const first = await getDb();
    restore();
    onTestFinished(serveTestDatabase(other));
    const second = await getDb();

    expect(first.ok && first.db).toBe(database.db);
    expect(second.ok && second.db).toBe(other.db);
  });
});
