// The sets of glossary section 4.1 that the screens of the sensitivity, the verdicts and
// the profiles show (08 Sensitivity and verdict), in the shape of `VALUE_LABELS`, which
// takes this table whole: each set by the glossary's type name, with the UI label of each
// value in the order of its table. The exits of a tally come first, as the glossary lists
// them under the cases; the sets of its section "Sensitivity, verdicts and profiles"
// follow in its order. Each set joins it in the pull request of the screen that first
// shows it.

/** The sets of glossary section 4.1 of the sensitivity screens, by type name: code value, UI label. */
export const SENSITIVITY_VALUE_LABELS = {
  TallyExitReason: [
    ['dismissed', 'Dismissed'],
    ['merged', 'Merged with another event'],
    ['deleted', 'Deleted'],
    ['replaced_at_import', 'Replaced at import'],
    ['erased', 'Erased by requalification'],
    ['no_longer_derived', 'No longer derived from the calendar'],
  ],
  VerdictLevel: [
    ['inconclusive', 'Inconclusive'],
    ['possible', 'Possible'],
    ['probable', 'Probable'],
  ],
  ConfidenceStepDownReason: [
    ['high_dispersion', 'Cases disagree'],
    ['high_doubtful_share', 'Many doubtful cases'],
    ['fragile_verdict', 'Fragile verdict'],
    ['dominant_player', 'One player brings most cases'],
  ],
  CoverageWarningKind: [
    ['type_not_covered', 'Type not covered by the backtest'],
    ['incomplete_profile', 'Incomplete profile'],
  ],
} as const;
