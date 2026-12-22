// The sets of glossary section 4.1 that the screens of the interface and access area show
// (12 Interface and access), in the shape of `VALUE_LABELS`, which takes them whole: each
// set by the glossary's type name, with the UI label of each value in the order of its
// table. They sit in a file of their own so that value-labels.ts stays within its size.

/** The sets of glossary section 4.1 of the interface and access area, by type name: code value, UI label. */
export const INTERFACE_VALUE_LABELS = {
  TodoSection: [
    ['requests_to_do', 'Backtest requests to do'],
    ['proposed_supplements', 'Proposed supplementary requests'],
    ['incidents', 'Incidents'],
    ['players', 'Players'],
    ['proposed_types', 'Proposed types'],
    ['events_and_cases_to_review', 'Events and cases to review'],
  ],
} as const;
