import { is, sql, TransactionRollbackError } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { signalRollbacksAsAnotherCopy } from './other-copy-rollbacks';
import { sequenceCounters } from './schema';
import { createTestDatabase, DATABASE_TEST_TIMEOUT_MS } from './test-database';

import type { SequenceName } from './sequence';
import type { Transaction } from './transaction';
import type { Database } from './types';

/** Writes the counter `name` in `tx`. */
async function writeCounter(tx: Transaction, name: SequenceName): Promise<void> {
  await tx.insert(sequenceCounters).values({ name, lastValue: 1 });
}

/** What `rolledBack` rejects with, and which copy's class and kind it answers to. */
async function rejectionOf(rolledBack: Promise<unknown>) {
  const [outcome] = await Promise.allSettled([rolledBack]);
  const error: unknown = outcome.status === 'rejected' ? outcome.reason : undefined;
  return {
    status: outcome.status,
    isOfThisCopy: error instanceof TransactionRollbackError,
    isRollback: is(error, TransactionRollbackError),
  };
}

const ROLLBACK_OF_ANOTHER_COPY = { status: 'rejected', isOfThisCopy: false, isRollback: true };

describe('signalRollbacksAsAnotherCopy', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    signalRollbacksAsAnotherCopy(db);
    return database.close;
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The names of the committed counters. */
  async function committedCounters(): Promise<readonly string[]> {
    const rows = await db.select({ name: sequenceCounters.name }).from(sequenceCounters);
    return rows.map((row) => row.name);
  }

  it('rolls a transaction back with an error that only its kind tells for a rollback', async () => {
    const rejection = await rejectionOf(
      db.transaction(async (tx) => {
        await writeCounter(tx, 'import_sequence');
        tx.rollback();
      }),
    );

    expect(rejection).toStrictEqual(ROLLBACK_OF_ANOTHER_COPY);
    await expect(committedCounters()).resolves.toStrictEqual([]);
  });

  it('rolls a savepoint back with the same error, the write around it kept', async () => {
    const rejection = await db.transaction(async (tx) => {
      await writeCounter(tx, 'import_sequence');
      return rejectionOf(
        tx.transaction(async (savepoint) => {
          await writeCounter(savepoint, 'request_reference_2026');
          savepoint.rollback();
        }),
      );
    });

    expect(rejection).toStrictEqual(ROLLBACK_OF_ANOTHER_COPY);
    await expect(committedCounters()).resolves.toStrictEqual(['import_sequence']);
  });

  it('commits a transaction that succeeds and returns its value, under the configuration it was given', async () => {
    const isolation = await db.transaction(
      async (tx) => {
        await writeCounter(tx, 'import_sequence');
        return tx
          .select({ level: sql<string>`current_setting('transaction_isolation')` })
          .from(sequenceCounters);
      },
      { isolationLevel: 'repeatable read' },
    );

    expect(isolation).toStrictEqual([{ level: 'repeatable read' }]);
    await expect(committedCounters()).resolves.toStrictEqual(['import_sequence']);
  });
});
