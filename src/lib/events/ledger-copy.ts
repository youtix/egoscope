import 'server-only';

import { sql } from 'drizzle-orm';

import { deletedPlayerEntries, withdrawalFingerprints, withdrawnEventCounter } from '@/lib/db';

import { keepWithdrawnCountAtLeast } from './ledger';

import type { Database, Transaction } from '@/lib/db';

/** A table of the ledger's entries: a keyed hash and the instant of its last decision. */
type EntryTable = typeof withdrawalFingerprints | typeof deletedPlayerEntries;

/**
 * Copies every entry of `table` from `previous` into `tx` with the instant it had there,
 * never the clock's; an entry that `tx` already holds keeps the later of its two instants,
 * as a second decision on the same subject does (CL-DSN-07).
 */
async function copyEntries(tx: Transaction, previous: Database, table: EntryTable): Promise<void> {
  const entries = await previous
    .select({ fingerprint: table.fingerprint, createdAt: table.createdAt })
    .from(table);
  if (entries.length === 0) {
    return;
  }
  await tx
    .insert(table)
    .values(entries)
    .onConflictDoUpdate({
      target: table.fingerprint,
      set: { createdAt: sql`greatest(${table.createdAt}, excluded.created_at)` },
    });
}

/**
 * Copies the withdrawal ledger of `previous`, the database that the installation leaves,
 * into the restore's transaction `tx` on the new database, before the data are loaded
 * (CL-TRV-06, CL-DSN-08, operations.md §2.5 step 2): every fingerprint and every
 * deleted-player entry with its own instant, an entry already there keeping the later of
 * its two instants, so that the horizon still counts from the last decision (CL-DSN-07);
 * and the withdrawn-events counter, which keeps the larger value. A second copy changes
 * nothing. The hashes travel as they are: they match the new database's events only while
 * `FINGERPRINT_KEY` is the same in both installations.
 */
export async function copyLedger(tx: Transaction, previous: Database): Promise<void> {
  await copyEntries(tx, previous, withdrawalFingerprints);
  await copyEntries(tx, previous, deletedPlayerEntries);
  const [counter] = await previous
    .select({ value: withdrawnEventCounter.value })
    .from(withdrawnEventCounter);
  await keepWithdrawnCountAtLeast(tx, counter?.value ?? 0);
}
