import 'server-only';

import { and, lt, lte } from 'drizzle-orm';

import { deletedPlayerEntries, withdrawalFingerprints } from '@/lib/db';

import type { Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

const MS_PER_DAY = 86_400_000;

/**
 * How long after an entry's instant a backup that starts may still hold its event: an
 * entry takes its instant inside the withdrawal's transaction, which commits a little
 * later. One hour, far above the longest transaction of the application and any
 * difference between the clocks of two instances (CL-DSN-07, coordinator ruling).
 */
export const BACKUP_HOLD_MARGIN_MS = 3_600_000;

/**
 * What the daily purge knows of the backups when it purges the ledger: its instant, the
 * fingerprint horizon in whole days of 24 hours (`backups.fingerprintHorizon`), and the
 * backup register (`backups.storedBackups`): whether it is in doubt, and the start of
 * each backup it lists as stored (CL-DSN-07, CL-TRV-04).
 */
export type FingerprintPurge = Readonly<{
  now: EpochMs;
  horizonDays: number;
  register: Readonly<{
    inDoubt: boolean;
    backups: readonly Readonly<{ startedAt: EpochMs }>[];
  }>;
}>;

/** A table of the ledger whose entries are a keyed hash and its creation instant. */
type EntryTable = typeof withdrawalFingerprints | typeof deletedPlayerEntries;

/**
 * The entries of `table` that the purge erases: older than the horizon, and held back by
 * no stored backup, one that started before the entry's instant plus the margin.
 */
function expiredIn(table: EntryTable, purge: FingerprintPurge) {
  const expired = lt(table.createdAt, new Date(purge.now - purge.horizonDays * MS_PER_DAY));
  const starts = purge.register.backups.map(({ startedAt }) => startedAt);
  if (starts.length === 0) {
    return expired;
  }
  const firstStart = Math.min(...starts);
  return and(expired, lte(table.createdAt, new Date(firstStart - BACKUP_HOLD_MARGIN_MS)));
}

/**
 * Erases, in the purge's transaction, the fingerprints and deleted-player entries that
 * are older than the horizon and that no stored backup holds back, and nothing while
 * the register is in doubt, so that an event never sits in a stored backup without its
 * entry. It returns nothing: a dated count would date withdrawals (DSN-29, CL-DSN-07,
 * CL-JOU-24).
 */
export async function purgeExpiredFingerprints(
  tx: Transaction,
  purge: FingerprintPurge,
): Promise<void> {
  if (purge.register.inDoubt) {
    return;
  }
  await tx.delete(withdrawalFingerprints).where(expiredIn(withdrawalFingerprints, purge));
  await tx.delete(deletedPlayerEntries).where(expiredIn(deletedPlayerEntries, purge));
}
