import { asc } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import {
  createTestDatabase,
  deletedPlayerEntries,
  withdrawalFingerprints,
  withdrawnEventCounter,
} from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import { copyLedger } from './ledger-copy';

import type { Database } from '@/lib/db';

// Three keyed hashes of 32 bytes, as the ledger stores them.
const FIRST = Buffer.alloc(32, 1);
const SECOND = Buffer.alloc(32, 2);
const THIRD = Buffer.alloc(32, 3);
// Monday 7 December 2026, 09:00 UTC, and the instants a day and two days later.
const EARLY = new Date(toEpochMs(Date.UTC(2026, 11, 7, 9)));
const LATER = new Date(toEpochMs(Date.UTC(2026, 11, 8, 9)));
const LATEST = new Date(toEpochMs(Date.UTC(2026, 11, 9, 9)));

type Entry = Readonly<{ fingerprint: Uint8Array; createdAt: Date }>;

/** The entries of both ledger tables of `db`, by hash, the hashes as plain bytes. */
async function ledgerOf(db: Database) {
  const read = async (table: typeof withdrawalFingerprints | typeof deletedPlayerEntries) => {
    const rows = await db
      .select({ fingerprint: table.fingerprint, createdAt: table.createdAt })
      .from(table)
      .orderBy(asc(table.fingerprint));
    return rows.map((row) => ({ fingerprint: [...row.fingerprint], createdAt: row.createdAt }));
  };
  const [counter] = await db
    .select({ value: withdrawnEventCounter.value })
    .from(withdrawnEventCounter);
  return {
    fingerprints: await read(withdrawalFingerprints),
    deletedPlayers: await read(deletedPlayerEntries),
    counter: counter?.value ?? null,
  };
}

/** `entries` as `ledgerOf` reads them. */
const asRead = (entries: readonly Entry[]) =>
  entries.map((entry) => ({ fingerprint: [...entry.fingerprint], createdAt: entry.createdAt }));

describe('copyLedger', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let previous: Database;
  let target: Database;

  beforeEach(async () => {
    const left = await createTestDatabase();
    onTestFinished(left.close);
    const created = await createTestDatabase();
    onTestFinished(created.close);
    previous = left.db;
    target = created.db;
  }, DATABASE_TEST_TIMEOUT_MS);

  const copy = async () => target.transaction(async (tx) => copyLedger(tx, previous));

  it('[CL-TRV-06] [CL-DSN-08] copies every fingerprint and deleted-player entry with its own instant, and the counter', async () => {
    const fingerprints = [
      { fingerprint: FIRST, createdAt: EARLY },
      { fingerprint: SECOND, createdAt: LATER },
    ];
    const deletedPlayers = [{ fingerprint: THIRD, createdAt: LATEST }];
    await previous.insert(withdrawalFingerprints).values(fingerprints);
    await previous.insert(deletedPlayerEntries).values(deletedPlayers);
    await previous.insert(withdrawnEventCounter).values({ value: 5 });

    await copy();

    await expect(ledgerOf(target)).resolves.toStrictEqual({
      fingerprints: asRead(fingerprints),
      deletedPlayers: asRead(deletedPlayers),
      counter: 5,
    });
  });

  it('[CL-TRV-06] [CL-DSN-07] keeps the later instant of an entry that the new database already holds, and the larger counter', async () => {
    await previous.insert(withdrawalFingerprints).values([
      { fingerprint: FIRST, createdAt: LATER },
      { fingerprint: SECOND, createdAt: LATER },
    ]);
    await previous.insert(deletedPlayerEntries).values([
      { fingerprint: FIRST, createdAt: LATER },
      { fingerprint: SECOND, createdAt: LATER },
    ]);
    await previous.insert(withdrawnEventCounter).values({ value: 5 });
    const held = [
      { fingerprint: FIRST, createdAt: EARLY },
      { fingerprint: SECOND, createdAt: LATEST },
    ];
    await target.insert(withdrawalFingerprints).values(held);
    await target.insert(deletedPlayerEntries).values(held);
    await target.insert(withdrawnEventCounter).values({ value: 7 });

    await copy();

    const kept = asRead([
      { fingerprint: FIRST, createdAt: LATER },
      { fingerprint: SECOND, createdAt: LATEST },
    ]);
    await expect(ledgerOf(target)).resolves.toStrictEqual({
      fingerprints: kept,
      deletedPlayers: kept,
      counter: 7,
    });
  });

  it('[CL-TRV-06] changes nothing at a second copy', async () => {
    await previous.insert(withdrawalFingerprints).values({ fingerprint: FIRST, createdAt: EARLY });
    await previous.insert(deletedPlayerEntries).values({ fingerprint: SECOND, createdAt: LATER });
    await previous.insert(withdrawnEventCounter).values({ value: 3 });
    await copy();
    const once = await ledgerOf(target);

    await copy();

    await expect(ledgerOf(target)).resolves.toStrictEqual(once);
    expect(once.counter).toBe(3);
  });

  it('[CL-TRV-06] copies an empty ledger as a counter at nothing', async () => {
    await copy();

    await expect(ledgerOf(target)).resolves.toStrictEqual({
      fingerprints: [],
      deletedPlayers: [],
      counter: 0,
    });
  });
});
