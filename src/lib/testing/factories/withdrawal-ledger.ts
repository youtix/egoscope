import { count } from 'drizzle-orm';

import { deletedPlayerEntries, withdrawalFingerprints } from '@/lib/db';
import { keepWithdrawnCountAtLeast, recordDeletedPlayer, recordFingerprint } from '@/lib/events';

import { firstRow } from '../rows';

import type { Database } from '@/lib/db';
import type { FingerprintSubject } from '@/lib/events';

/** How many entries the withdrawal ledger holds, of each kind. */
export type LedgerEntryCounts = Readonly<{ fingerprints: number; deletedPlayers: number }>;

/**
 * Records the fingerprint of `subject` as a withdrawal does, under the pinned key of the
 * tests, at the instant of the clock that the test installed (CL-DSN-06).
 */
export async function insertWithdrawalFingerprint(
  db: Database,
  subject: FingerprintSubject,
): Promise<void> {
  await db.transaction(async (tx) => {
    await recordFingerprint(tx, subject);
  });
}

/**
 * Records the deleted-player entry of `playerId` as a player-data deletion does, at the
 * instant of the clock that the test installed (CL-JOU-24).
 */
export async function insertDeletedPlayerEntry(db: Database, playerId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await recordDeletedPlayer(tx, playerId);
  });
}

/** Writes the withdrawn-events counter at `value`, unless it is already higher (DSN-29). */
export async function insertWithdrawnEventCount(db: Database, value: number): Promise<void> {
  await db.transaction(async (tx) => {
    await keepWithdrawnCountAtLeast(tx, value);
  });
}

/**
 * Counts the entries of the withdrawal ledger, which no operation gives out, so that a
 * test checks what a step left in it (DSN-29, CL-DSN-07).
 */
export async function ledgerEntryCounts(db: Database): Promise<LedgerEntryCounts> {
  const fingerprints = await db.select({ entries: count() }).from(withdrawalFingerprints);
  const deletedPlayers = await db.select({ entries: count() }).from(deletedPlayerEntries);
  return {
    fingerprints: firstRow(fingerprints, 'the count of the fingerprints').entries,
    deletedPlayers: firstRow(deletedPlayers, 'the count of the deleted-player entries').entries,
  };
}
