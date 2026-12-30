// The sets that the screens of the journal, the scheduled tasks and the incidents show, in
// the shape of `VALUE_LABELS`, which takes this table whole: each set by the glossary's type
// name, with the label of each value in the order of its table. The levels and categories of
// the journal, the triggers and results of a task run, the days of a weekly schedule, which
// are those of the backup, the kinds and failure causes of a backup, the kinds of an export
// and of a restored file, and the origins of the parameters come from glossary section 4.1,
// the names of the scheduled tasks from section 9.1 and those of the incident kinds from
// section 9.2; the two quota kinds take the name before " — {service function}", which their
// writer adds: "Quota reached — Language model".

/**
 * The sets of glossary sections 4.1 (the journal, the task runs, the parameter origins, the
 * backups, the exports and the restore), 9.1 (the scheduled tasks) and 9.2 (the incident
 * kinds), by type name: stored value, English label (TRV-26, TRV-34, TRV-41, TRV-43, TRV-50,
 * TRV-52, TRV-53).
 */
export const JOURNAL_VALUE_LABELS = {
  // --- Operations (section 4.1) ------------------------------------------------------
  JournalLevel: [
    ['info', 'Info'],
    ['warning', 'Warning'],
    ['incident', 'Incident'],
  ],
  JournalEntryCategory: [
    ['task_pass', 'Task'],
    ['profile_recalculation', 'Recalculation'],
    ['service_failure', 'Service failure'],
    ['incident', 'Incident'],
    ['user_action', 'Your action'],
    ['import_refused', 'Import refused'],
    ['parameter_change', 'Parameter change'],
    ['login_refused', 'Login refused'],
    ['login_lockout', 'Login locked'],
    ['telegram_message', 'Telegram message'],
    ['trigger_refused', 'Refused trigger'],
  ],
  TaskRunTrigger: [
    ['scheduled', 'Scheduled'],
    ['on_demand', 'On demand'],
  ],
  TaskRunResult: [
    ['succeeded', 'Succeeded'],
    ['failed', 'Failed'],
    ['interrupted', 'Interrupted'],
    ['source_late', 'Source late'],
  ],
  ParameterOrigin: [
    ['journal_decision', 'Decision'],
    ['journal_hypothesis', 'Hypothesis'],
    ['local_hypothesis', 'Local hypothesis, to be confirmed'],
  ],
  BackupDay: [
    ['monday', 'Monday'],
    ['tuesday', 'Tuesday'],
    ['wednesday', 'Wednesday'],
    ['thursday', 'Thursday'],
    ['friday', 'Friday'],
    ['saturday', 'Saturday'],
    ['sunday', 'Sunday'],
    ['every_day', 'every day'],
  ],
  BackupKind: [
    ['weekly', 'Scheduled'],
    ['manual', 'On demand'],
    ['before_update', 'Before an update'],
  ],
  BackupFailureCause: [
    ['missing_key', 'Backup key missing'],
    ['missing_token', 'Storage token missing or refused'],
    ['storage_unreachable', 'Storage unreachable'],
    ['storage_not_private', 'Storage not private'],
    ['upload_failed', 'Upload failed'],
    ['verification_failed', 'Verification failed'],
  ],
  ExportKind: [
    ['full', 'Full export'],
    ['players', 'Players'],
    ['events', 'Events'],
    ['cases', 'Cases'],
    ['profiles', 'Profiles'],
  ],
  RestoreSourceKind: [
    ['backup', 'Backup'],
    ['full_export', 'Full export'],
  ],
  InstallationCheckResult: [
    ['success', 'OK'],
    ['failure', 'Failed'],
  ],
  // --- Scheduled tasks (section 9.1) and incident kinds (section 9.2) ----------------
  TaskKey: [
    ['statistics-update', 'Schedule and statistics update'],
    ['statistics-fetch', 'Pending statistics fetch resumption'],
    ['calendar-derivation', 'Calendar derivation'],
    ['recalculation', 'Recalculation'],
    ['link-check', 'Link check'],
    ['purge', 'Data purge'],
    ['backup', 'Backup'],
    ['news-collection', 'News collection'],
    ['detection', 'Event detection'],
    ['classification-resume', 'Classification queue resumption'],
    ['game-tracking', 'Game tracking'],
    ['notification-dispatch', 'Notification sending'],
  ],
  IncidentKind: [
    ['press_source_down', 'Press source down'],
    ['collection_impossible', 'Collection impossible'],
    ['press_source_silent', 'Silent press source'],
    ['feed_too_short', 'Add a collection time'],
    ['quota_reached', 'Quota reached'],
    ['quota_warning', 'Quota warning'],
    ['database_volume_warning', 'Database volume warning'],
    ['stats_source_unavailable', 'Stats source unavailable'],
    ['stats_source_schema_changed', 'Stats source format changed'],
    ['task_not_run', 'Task not run'],
    ['backup_failed', 'Backup failed'],
    ['logins_refused', 'Logins refused'],
    ['telegram_link_broken', 'Telegram link broken'],
    ['export_reminder', 'Export reminder'],
  ],
} as const;
