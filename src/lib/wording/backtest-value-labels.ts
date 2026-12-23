// The sets of glossary section 4.1 that the backtest screens show (the requests, their imports and
// the coverage of a player), in the shape of `VALUE_LABELS`, which takes this table whole: each
// set by the glossary's type name, with the UI label of each value in the order of its table.
// Each set joins it in the pull request of the screen that first shows it.

/** The sets of glossary section 4.1 of the backtests, by type name: code value, UI label. */
export const BACKTEST_VALUE_LABELS = {
  BacktestRequestKind: [
    ['initial', 'Initial request'],
    ['supplement', 'Supplementary request'],
    ['full_redo', 'Full redo'],
  ],
  BacktestRequestTrigger: [
    ['manual_action', 'Requested by you'],
    ['detection', 'Detection'],
    ['type_validated', 'Type validated'],
    ['type_reactivated', 'Type reactivated'],
    ['type_broadened', 'Type broadened'],
    ['incomplete_import', 'Incomplete import'],
  ],
  RequestCancellationReason: [['player_withdrawn', 'Player withdrawn']],
  // The reasons of the remaining refusals that a request shows (IMP-24).
  ImportRefusalReason: [
    ['type_missing', 'Type missing'],
    ['type_unknown', 'Unknown type'],
    ['public_date_missing', 'Public date missing'],
    ['public_date_malformed', 'Public date not in an accepted form'],
    ['public_date_nonexistent', 'Public date does not exist'],
    ['description_missing', 'Description missing'],
    ['description_too_long', 'Description too long'],
    ['description_quotation_mark', 'Quotation mark in the description'],
    ['no_valid_source', 'No valid source left'],
    ['source_before_public_date', 'Source too far before the public date'],
  ],
  PlayerCoverageSituation: [
    ['unprofiled', 'No backtest yet'],
    ['profiled', 'Profiled'],
  ],
  // Whether the measured game of an event attached to a request is ahead (BKT-18, CL-BKT-23).
  MeasuredGameTiming: [
    ['upcoming', 'Upcoming'],
    ['played', 'Played'],
  ],
} as const;
