// The sets of glossary section 4.1 that the backtest requests and the coverage show
// (05 Backtest request and prompt), in the shape of `VALUE_LABELS`, which takes them whole:
// each set by the glossary's type name, with the UI label of each value in the order of its
// table. They sit in a file of their own so that value-labels.ts stays within its size.

/** The sets of glossary section 4.1 of the backtest requests and the coverage, by type name: code value, UI label. */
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
  PlayerCoverageSituation: [
    ['unprofiled', 'No backtest yet'],
    ['profiled', 'Profiled'],
  ],
} as const;
