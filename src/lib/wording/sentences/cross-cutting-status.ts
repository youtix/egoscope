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

  // The status screen, the Lot 2 checks of its installation check: the language model, each
  // provider of its chain and its quota, a news feed that failed, by its outlet, and Telegram,
  // which refuses the bot or keeps the app on the periodic check (TRV-47, CA-TRV-15, TEL-31)
  installationCheckModelNotConfigured:
    'The language model is not configured: set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_AI_API_TOKEN in the Vercel project settings, then deploy again.',
  installationCheckPrimaryModelUnknown:
    'The app does not know the model "{model}": correct "Primary language model" in the parameters.',
  installationCheckFallbackModelUnknown:
    'The app does not know the model "{model}": correct "Fallback language model" in the parameters.',
  installationCheckProviderSilent:
    '{provider} gave no usable answer: it may be out of service, so run the check again later, or it may refuse the key, so check {variables} in the Vercel project settings.',
  installationCheckQuotaReached:
    'The quota of {service} is reached: run the check again after its reset.',
  installationCheckQuotaReachedUntil:
    'The quota of {service} is reached until {date}: run the check again after that.',
  installationCheckFeedFailed: '{outlet}: {problem}',
  installationCheckTelegramNotConfigured:
    'Telegram is not configured: set TELEGRAM_BOT_TOKEN to the token that BotFather gives, in the Vercel project settings, then deploy again.',
  installationCheckTelegramToken:
    "Telegram refuses the bot's token: create a new one with BotFather, set it as TELEGRAM_BOT_TOKEN in the Vercel project settings, then deploy again.",
  installationCheckTelegramSilent: 'Telegram gave no usable answer: run the check again later.',
  installationCheckPollingVariable:
    'Messages to the bot still arrive, but more slowly, by a periodic check (polling): the webhook needs {variable}, which is missing. Set it in the Vercel project settings, deploy again, then run the check again.',
  installationCheckPollingRefused:
    'Messages to the bot still arrive, but more slowly, by a periodic check (polling): Telegram refused the webhook and said "{description}". Correct APP_BASE_URL or TELEGRAM_WEBHOOK_SECRET in the Vercel project settings, deploy again, then run the check again.',
  installationCheckPollingDelivery:
    'Messages to the bot still arrive, but more slowly, by a periodic check (polling): Telegram could not deliver to the webhook on {date} and said "{message}". Check that APP_BASE_URL is the public address of the app, then run the check again.',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
