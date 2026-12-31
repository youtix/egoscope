/**
 * The fixed sentences of 14 Cross-cutting requirements in English (glossary section 7) that
 * the status screen, /status, reads, by name, in commented groups, one per screen or task,
 * each naming the requirements it serves. They continue cross-cutting.ts, whose cap of lines
 * they would pass, and are read under the same keys, `crossCutting.<name>`.
 */
export const crossCuttingStatusSentences = {
  // The status screen, the owner's data outside the database: its backups, the last attempt
  // with its size or the cause of its failure, those stored and a register in doubt, and what
  // makes the first one (TRV-50, CL-TRV-04, CL-DSN-07); and its exports, the last ones, the
  // reminder, the warning that stands above the links and what each file is for (TRV-52,
  // TRV-54, TRV-56, CL-TRV-22)
  statusBackups: 'Backups',
  statusLastBackup: 'Last backup',
  statusBackupKind: 'Kind',
  statusBackupSize: 'Size',
  statusBackupMegabytes: '{size} MB',
  statusBackupFailureCause: 'Cause of the failure',
  statusNewestStoredBackup: 'Newest stored backup',
  statusStoredBackups: 'Stored backups',
  statusBackupsStored: '{n} stored, {kept} kept at most',
  statusBackupsInDoubt:
    'An old backup could not be deleted, or its deletion could not be verified: it may still exist. The app tries again by itself.',
  statusNoBackup: 'No backup yet',
  statusNoBackupReason:
    'The scheduled task makes the first one, and so does an update that changes the data structure.',
  statusExports: 'Exports',
  statusLastFullExport: 'Last full export',
  statusLastPartialExport: 'Last partial export',
  statusNoPartialExport: 'No partial export yet.',
  statusExportReminder:
    'Export reminder: your data has no recent full export. Download one below and keep it in a private place.',
  statusExportWarning:
    'An export holds all your data: keep it in a private place. It also keeps an event that you withdraw later: delete your earlier exports yourself.',
  statusExportFormats:
    'The full export can rebuild the app. The four others open in a spreadsheet.',
  statusDownloadFull: 'Download the full export',
  statusDownloadPlayers: 'Download the players',
  statusDownloadEvents: 'Download the events',
  statusDownloadCases: 'Download the cases',
  statusDownloadProfiles: 'Download the profiles',

  // The status screen while Lot 2 is active, the classification queue: when it is planned to
  // resume, why it is empty and the way to its screen (DET-11, TRV-46, IHM-56). Its title and
  // its two numbers are `interface.classificationQueue` and `collection.hubQueue`
  classificationPlannedResumption: 'Planned resumption',
  statusClassificationEmpty: 'No article waiting for classification',
  statusClassificationEmptyReason:
    'The collection puts an article here when it may name a followed player, and the article waits until the model has classified it.',
  statusOpenClassificationQueue: 'Open the classification queue',

  // The status screen, its last restore: the file, what the restore loaded and applied again,
  // its consistency, its warnings, and what shows one when none is on record (TRV-53,
  // CL-TRV-06). The number of players restored takes the label of the followed players,
  // `interface.players`
  statusLastRestore: 'Last restore',
  statusRestoredAt: 'Restored',
  statusRestoredFile: 'File restored',
  statusRestoredFileOf: '{kind} of {date}',
  statusRestoredEvents: 'Events',
  statusRestoredCases: 'Cases',
  statusRestoredResults: 'Research results',
  statusPlayersDeletedAgain: 'Players deleted again',
  statusEventsWithdrawnAgain: 'Events withdrawn again',
  statusConsistencyCheck: 'Consistency check',
  statusConsistencyPassed: 'Passed',
  statusConsistencyFailed: 'Failed: the restore is kept, but its data does not match the file.',
  statusRestoreChangesLost:
    'Changes made after {date} — imports, corrections, dismissals, requalifications, settings — are lost.',
  statusRestoreLedgerLost:
    'The withdrawal ledger could not be carried over: events withdrawn after {date} may be back and must be withdrawn again.',
  statusRestoreBeyondHorizon:
    'This file is older than the fingerprint horizon: events withdrawn between {date} and {start} may be back.',
  statusRestoreEventsToCheck:
    'Events to check: several events, or none on the day but some close to it, match a withdrawal.',
  statusNoRestore: 'No restore on record',
  statusNoRestoreReason:
    "A restore made with the restore command shows here until the journal's retention ends.",

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
