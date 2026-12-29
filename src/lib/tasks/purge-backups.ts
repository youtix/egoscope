// The purge's steps of the backups and of the withdrawal ledger (module map §4 `purge`): the
// backup prune, the ledger's expired entries and the export reminder. `purge.ts` lists them in
// their order.
import { backupStorage } from '@/lib/backup-storage';
import { exportReminderDue, fingerprintHorizon, pruneBackups, storedBackups } from '@/lib/backups';
import { purgeExpiredFingerprints } from '@/lib/events';

import type { Transaction } from '@/lib/db';
import type { TaskContext } from '@/lib/scheduler';
import type { EpochMs } from '@/lib/time';

/**
 * The backup prune (module map §4 `purge`; TRV-50, CL-TRV-04): aligns the register with the
 * storage's listing and deletes the backups beyond `backups.kept`, their number being the
 * answer. Its storage calls run outside any transaction, and it opens its own.
 */
export async function pruneBackupFiles(context: TaskContext): Promise<number> {
  const rotation = await pruneBackups(context.db, {
    storage: backupStorage(),
    // Nothing in a pass stops a run early: the signal is one that nothing aborts.
    context: { deadline: context.budget.endsAt, signal: new AbortController().signal },
    passId: context.passId,
  });
  return rotation.deleted;
}

/**
 * Erases the ledger's entries past the fingerprint horizon that no stored backup holds back,
 * none while the register is in doubt (module map §4 `purge`; CL-DSN-07), the register being
 * read in the transaction of the erasure. The answer is always 0, and nothing is journaled or
 * logged: a dated count would date withdrawals (DSN-29).
 */
export async function purgeLedger(
  tx: Transaction,
  at: Readonly<{ now: EpochMs }>,
): Promise<number> {
  await purgeExpiredFingerprints(tx, {
    now: at.now,
    horizonDays: await fingerprintHorizon(tx),
    register: await storedBackups(tx),
  });
  return 0;
}

/**
 * Opens the export reminder in the pass `at.passId` once `backups.exportReminderDays` have
 * passed (module map §4 `purge`; TRV-54, CL-TRV-22). It deletes nothing.
 */
export async function remindExport(
  tx: Transaction,
  at: Readonly<{ now: EpochMs; passId: string }>,
): Promise<number> {
  await exportReminderDue(tx, at);
  return 0;
}
