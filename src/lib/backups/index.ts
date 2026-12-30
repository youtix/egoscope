// The public API of backup, export and restore (module map, section 2.1): one slot per
// file that the plan gives the module, with the operations it exports. A task adds its
// exports in its own file's slot only (section 9).

// export.ts: exportAll, exportPartial, exportJournal (F-export)
export { exportAll, exportJournal, exportPartial, isExportKind } from './export';
export type { Download, JournalExportRequest } from './export';

// queries.ts: lastExport, exportReminderDue (F-export), lastPartialExport (SX-status-backups)
export { exportReminderDue, lastExport, lastPartialExport } from './queries';
export type { ExportKind, PartialExport, PartialExportKind } from './queries';

// F-backups: runBackup, pruneBackups, fingerprintHorizon, storedBackups, checkStorage,
//   lastBackup, beforeMigration
export type { BackupKind } from './archive';
export { beforeMigration } from './before-migration';
export type {
  BeforeMigrationDone,
  BeforeMigrationFailure,
  BeforeMigrationOutcome,
  BeforeMigrationRequest,
  IncidentWrite,
  Registration,
} from './before-migration';
export { runBackup } from './backup';
export type { BackupMade, BackupOutcome, BackupRequest } from './backup';
export { fingerprintHorizon, lastBackup, pruneBackups, storedBackups } from './prune';
export type {
  BackupAttempt,
  BackupRegister,
  Rotation,
  RotationRequest,
  StoredBackup,
} from './prune';
export { checkStorage } from './storage-check';
export type { StorageCheck, StorageCheckFailure, StorageCheckStep } from './storage-check';
export type { BackupFailureCause, StorageAccess } from './storage-calls';

// F-restore: restoreSummary, purgeRestoreReports
export type { ArchiveManifest, ArchiveRefusal } from './archive-read';
export { purgeRestoreReports, restore, restoreSummary } from './restore';
export type {
  LedgerReapplied,
  Restored,
  RestoredCounts,
  RestoreRefusal,
  RestoreSteps,
  RestoreSummary,
} from './restore';
export type { FailedCheck } from './restore-check';
export { archiveOf, downloadBackup } from './restore-source';
export type { SourceRefusal } from './restore-source';
