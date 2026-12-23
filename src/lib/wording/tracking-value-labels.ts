// The sets of glossary section 4.1 that the screens of the tracking screens and the validation show, in the shape of
// `VALUE_LABELS`, which takes this table whole: each set by the glossary's type name, with
// the UI label of each value in the order of its table. Each set joins it in the pull
// request of the screen that first shows it.

/** The sets of glossary section 4.1 of the tracking screens and the validation, by type name: code value, UI label. */
export const TRACKING_VALUE_LABELS = {
  // The value `overall_subrow` has no label of its own: a sub-row is named by its kind.
  ValidationRowScope: [
    ['type', 'Type'],
    ['player', 'Player'],
    ['player_type_pair', 'Player and type'],
    ['overall', 'Overall'],
  ],
  OverallSubrowKind: [
    ['probable_profile', 'Probable profile'],
    ['possible_profile', 'Possible profile'],
    ['general_trend', 'General trend'],
  ],
} as const;
