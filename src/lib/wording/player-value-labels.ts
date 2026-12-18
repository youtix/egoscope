// The sets of glossary section 4.1 that the followed players' screens show (01 Followed
// players), in the shape of `VALUE_LABELS`, which takes them whole: each set by the
// glossary's type name, with the UI label of each value in the order of its table. They
// sit in a file of their own so that value-labels.ts stays within its size.

/** The sets of glossary section 4.1 of the followed players, by type name: code value, UI label. */
export const PLAYER_VALUE_LABELS = {
  PlayerStatusChangeReason: [
    ['prolonged_absence', 'Prolonged absence'],
    ['end_of_career', 'End of career'],
    ['left_nba', 'Left the NBA'],
    ['insufficient_exposure', 'Insufficient exposure'],
    ['other', 'Other'],
  ],
  TeamChangeOrigin: [
    ['observed', 'Observed'],
    ['entered', 'Entered'],
  ],
  TeamChangeVerification: [
    ['unverified', 'Not yet verified'],
    ['verified', 'Verified by the game of {date}'],
  ],
  NameVariantKind: [
    ['spelling', 'Spelling variant'],
    ['nickname', 'Nickname'],
  ],
} as const;
