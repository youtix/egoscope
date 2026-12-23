// The sets of glossary section 4.1 that the screens and the messages of the notifications show,
// in the shape of `VALUE_LABELS`, which takes this table whole: each set by the glossary's type
// name, with the UI label of each value in the order of its table. Each set joins it in the
// pull request of the screen or the message that first shows it.

/** The sets of glossary section 4.1 of the notifications, by type name: code value, UI label. */
export const NOTIFICATION_VALUE_LABELS = {
  DerivationDropReason: [
    ['date_changed', "the game's date changed"],
    ['opponent_changed', 'the opponent changed'],
    ['game_canceled', 'the game was canceled'],
    ['player_left_team', 'the player is no longer with that team'],
    ['birthday_corrected', "the player's birthday was corrected"],
    ['team_history_corrected', "the player's team history was corrected"],
    ['mapping_changed', "the player's statistics mapping changed"],
  ],
  ServiceRole: [
    ['hosting', 'Hosting'],
    ['database', 'Database'],
    ['stats_source', 'Stats source'],
    ['language_model', 'Language model'],
    ['news_feeds', 'News feeds'],
    ['notifications', 'Notifications'],
    ['trigger_service', 'Task trigger'],
    ['backup_storage', 'Backup storage'],
  ],
} as const;
