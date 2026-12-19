// The sets of glossary section 4.1 that the screens of the journal, the scheduled tasks and
// the incidents show, in the shape of `VALUE_LABELS`, which takes this table whole: each set
// by the glossary's type name, with the UI label of each value in the order of its table.
// Each set joins it in the pull request of the screen that first shows it.

/**
 * The sets of glossary section 4.1 of the journal, the scheduled tasks and the incidents, by
 * type name: code value, UI label.
 */
export const JOURNAL_VALUE_LABELS = {
  // --- Operations ------------------------------------------------------------------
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
} as const;
