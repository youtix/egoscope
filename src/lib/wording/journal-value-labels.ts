// The names of the scheduled tasks (glossary section 9.1) and of the incident kinds
// (section 9.2), by the type name of their stored set, in the shape of `VALUE_LABELS`,
// which takes both sets whole. Each value is a stored key with its English name, in the
// order of its section's table; the two quota kinds take the name before
// " — {service function}", which their writer adds: "Quota reached — Language model".

/** The sets of glossary sections 9.1 and 9.2, by their type name: stored key, English name. */
export const JOURNAL_VALUE_LABELS = {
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
