import 'server-only';

import { asc, desc, eq, lt } from 'drizzle-orm';
import { z } from 'zod';

import { endAllSessions, lockOrCreateAccount } from '@/lib/auth';
import { restoreReportEvents, restoreReports } from '@/lib/db';
import { err, ok } from '@/lib/result';
import { now, toEpochMs } from '@/lib/time';

import { openArchive } from './archive-read';
import { fingerprintHorizon } from './prune';
import { consistencyFailures } from './restore-check';
import {
  clearTables,
  continueNumbers,
  issuedNumbers,
  loadTables,
  tableCounts,
} from './restore-load';

import type { ArchiveManifest, ArchiveRefusal, OpenedArchive } from './archive-read';
import type { FailedCheck } from './restore-check';
import type { IssuedNumbers } from './restore-load';
import type { AccountError } from '@/lib/auth';
import type { Database, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { EpochMs } from '@/lib/time';

/**
 * What the re-application of the withdrawal ledger did to the restored data (CL-TRV-06,
 * operations.md §2.5 step 4): the players deleted again, the events withdrawn again under
 * a fingerprint, and the restored events left for the owner to check.
 */
export type LedgerReapplied = Readonly<{
  playersDeletedAgain: number;
  eventsWithdrawnAgain: number;
  eventsToCheck: readonly number[];
}>;

/**
 * What a restore needs besides its target and its archive (TRV-53, CL-TRV-06): the
 * database that the installation leaves, when it is still reachable, and the two steps of
 * the withdrawal ledger that the modules after `backups` own, run in the restore's
 * transaction: the copy of the previous database's ledger (`events.copyLedger`) and its
 * re-application to the restored data (`withdrawal.reapplyLedger`). The re-application
 * erases several events in that transaction, so it locks all their event rows, in
 * ascending id, before its first case lock, as `sensitivity.eraseEventData` requires.
 */
export type RestoreSteps = Readonly<{
  previous: Database | null;
  copyLedger: (tx: Transaction, previous: Database) => Promise<void>;
  reapplyLedger: (
    tx: Transaction,
    backup: ArchiveManifest,
  ) => Promise<LedgerReapplied> | LedgerReapplied;
}>;

/** Why nothing was restored: the archive's refusal, or the account's that a target without one cannot get. */
export type RestoreRefusal = ArchiveRefusal | Readonly<{ kind: 'account'; error: AccountError }>;

/**
 * A restore committed (TRV-53, CL-TRV-06): whether it created the account, which the owner
 * then reaches with the initial password and replaces, and the checks of its consistency
 * that failed, none when it is consistent.
 */
export type Restored = Readonly<{ accountCreated: boolean; failedChecks: readonly FailedCheck[] }>;

/** The counts that the restore summary shows, from the rows that the restore loaded (CA-TRV-16). */
export type RestoredCounts = Readonly<{
  players: number;
  events: number;
  cases: number;
  researchResults: number;
}>;

/**
 * The last restore, as the status screen and the restore command show it (TRV-53,
 * CA-TRV-16, CL-TRV-06): when it ran, the date of its file and its kind, the counts of
 * what it loaded, what it re-applied, the events to check, and what its warnings need:
 * whether the ledger was carried over, whether the file is older than the fingerprint
 * horizon, which started at `horizonStart`, and whether the consistency check passed.
 */
export type RestoreSummary = Readonly<{
  restoredAt: EpochMs;
  backupCreatedAt: EpochMs;
  sourceKind: typeof restoreReports.$inferSelect.sourceKind;
  counts: RestoredCounts;
  playersDeletedAgain: number;
  eventsWithdrawnAgain: number;
  eventsToCheck: readonly number[];
  ledgerCarriedOver: boolean;
  olderThanHorizon: boolean;
  horizonStart: EpochMs;
  consistencyCheckPassed: boolean;
}>;

const DAY_MS = 86_400_000;

// The counts that the summary shows, among those of every table that a report records.
const shownCounts = z.looseRecord(
  z.enum(['followed_players', 'events', 'cases', 'imports']),
  z.int(),
);

/** The archive's tables as the consistency check reads them. */
const definitionsOf = (archive: OpenedArchive) => archive.tables.map((table) => table.definition);

/** The instant that the fingerprint horizon of `db` reaches back to from `at` (CL-DSN-07). */
async function horizonStartAt(db: Database, at: EpochMs): Promise<EpochMs> {
  return toEpochMs(at - (await fingerprintHorizon(db)) * DAY_MS);
}

/** Records the report of a restore and the events it leaves to check (CL-TRV-06). */
async function report(
  tx: Transaction,
  archive: OpenedArchive,
  outcome: Readonly<{
    counts: Readonly<Record<string, number>>;
    reapplied: LedgerReapplied;
    ledgerCarriedOver: boolean;
    passed: boolean;
  }>,
): Promise<void> {
  const restoredAt = now();
  const { exportedAt, backupKind } = archive.manifest;
  const created = await tx
    .insert(restoreReports)
    .values({
      restoredAt: new Date(restoredAt),
      backupCreatedAt: new Date(exportedAt),
      sourceKind: backupKind === null ? 'full_export' : 'backup',
      tableCounts: outcome.counts,
      playersDeletedAgain: outcome.reapplied.playersDeletedAgain,
      eventsWithdrawnAgain: outcome.reapplied.eventsWithdrawnAgain,
      ledgerCarriedOver: outcome.ledgerCarriedOver,
      olderThanHorizon: exportedAt < (await horizonStartAt(tx, restoredAt)),
      consistencyCheckPassed: outcome.passed,
    })
    .returning({ id: restoreReports.id });
  // One row: the report just recorded.
  for (const { id } of created) {
    const events = outcome.reapplied.eventsToCheck.map((playerEventId) => ({
      restoreReportId: id,
      playerEventId,
    }));
    if (events.length > 0) {
      await tx.insert(restoreReportEvents).values(events);
    }
  }
}

/** Step 3 of a restore in `tx`: the archive loaded, every number continued from those `kept` too. */
async function load(
  tx: Transaction,
  archive: OpenedArchive,
  kept: readonly IssuedNumbers[],
): Promise<Readonly<Record<string, number>>> {
  const target = await issuedNumbers(tx);
  await clearTables(tx, definitionsOf(archive));
  await loadTables(tx, archive.tables);
  const counts = await tableCounts(tx, definitionsOf(archive));
  await continueNumbers(tx, [target, ...kept], archive.manifest.identitySequences);
  return counts;
}

/**
 * Restores the archive `file`, a full export or a decrypted backup, into `db`, the
 * current database or a new empty one, migrated, through its direct connection, in one
 * transaction (TRV-53, CA-TRV-16, CL-TRV-05, CL-TRV-06, operations.md §2.5): opens and
 * verifies the archive first, refused whole when it is not one of this build; locks the
 * account, or creates it from the configured initial password on a target that has none;
 * copies the withdrawal ledger of the previous database when it is given; replaces every
 * archived table with the archive's rows in two passes, the ledger and the account data
 * kept; continues every `sequence_counters` row and identity sequence from the larger of
 * the target's value, the previous database's and the backup's; runs the re-application
 * of the ledger; runs the consistency check; records the restore summary; then erases
 * every draft and ends every session with the reason `restored`. A failed consistency
 * check is kept, and given back with the restore.
 */
export async function restore(
  db: Database,
  file: Uint8Array,
  steps: RestoreSteps,
): Promise<Result<Restored, RestoreRefusal>> {
  const archive = await openArchive(file);
  if (!archive.ok) {
    return archive;
  }
  // Loaded only by a restore: `drafts` reads the barrel of `device-drafts`, whose client hook
  // does not load under React's server condition, and the deploy step loads this module's
  // barrel under it for the backup before a migration (TRV-55, scripts/migrate.ts).
  const { eraseAllDrafts } = await import('@/lib/drafts');
  const { previous } = steps;
  const kept = previous === null ? [] : [await previous.transaction(issuedNumbers)];
  return db.transaction(async (tx) => {
    const account = await lockOrCreateAccount(tx);
    if (!account.ok) {
      return err({ kind: 'account', error: account.error });
    }
    if (previous !== null) {
      await steps.copyLedger(tx, previous);
    }
    const counts = await load(tx, archive.value, kept);
    const reapplied = await steps.reapplyLedger(tx, archive.value.manifest);
    const failedChecks = await consistencyFailures(tx, {
      tables: archive.value.tables,
      counts,
      withdrawnEventCount: archive.value.manifest.withdrawnEventCount,
    });
    await report(tx, archive.value, {
      counts,
      reapplied,
      ledgerCarriedOver: previous !== null || !account.value.created,
      passed: failedChecks.length === 0,
    });
    await eraseAllDrafts(tx);
    await endAllSessions(tx, 'restored');
    return ok({ accountCreated: account.value.created, failedChecks });
  });
}

/**
 * The summary of the last restore, or null when the installation has never been restored
 * (TRV-53, CA-TRV-16, CL-TRV-06): the status screen shows it, and the restore command
 * prints it.
 */
export async function restoreSummary(db: Database): Promise<RestoreSummary | null> {
  const [last] = await db
    .select()
    .from(restoreReports)
    .orderBy(desc(restoreReports.restoredAt), desc(restoreReports.id))
    .limit(1);
  if (last === undefined) {
    return null;
  }
  const events = await db
    .select({ id: restoreReportEvents.playerEventId })
    .from(restoreReportEvents)
    .where(eq(restoreReportEvents.restoreReportId, last.id))
    .orderBy(asc(restoreReportEvents.playerEventId));
  const restoredAt = toEpochMs(last.restoredAt.getTime());
  const counts = shownCounts.parse(last.tableCounts);
  return {
    restoredAt,
    backupCreatedAt: toEpochMs(last.backupCreatedAt.getTime()),
    sourceKind: last.sourceKind,
    counts: {
      players: counts.followed_players,
      events: counts.events,
      cases: counts.cases,
      researchResults: counts.imports,
    },
    playersDeletedAgain: last.playersDeletedAgain,
    eventsWithdrawnAgain: last.eventsWithdrawnAgain,
    eventsToCheck: events.map((event) => event.id),
    ledgerCarriedOver: last.ledgerCarriedOver,
    olderThanHorizon: last.olderThanHorizon,
    horizonStart: await horizonStartAt(db, restoredAt),
    consistencyCheckPassed: last.consistencyCheckPassed,
  };
}

/**
 * Deletes the restore reports older than `retentionDays` at `now`, with the events they
 * listed, in the caller's transaction, and gives how many it deleted: the purge step of
 * the journal's retention (module map §2.1, §4 purge, CL-TRV-06).
 */
export async function purgeRestoreReports(
  tx: Transaction,
  retention: Readonly<{ now: EpochMs; retentionDays: number }>,
): Promise<number> {
  const cutoff = new Date(retention.now - retention.retentionDays * DAY_MS);
  const deleted = await tx
    .delete(restoreReports)
    .where(lt(restoreReports.restoredAt, cutoff))
    .returning({ id: restoreReports.id });
  return deleted.length;
}
