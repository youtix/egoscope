// The sets of glossary section 4.1 that the screens of the event types and their sheets
// show (02 Event taxonomy), in the shape of `VALUE_LABELS`, which takes them whole: each
// set by the glossary's type name, with the UI label of each value in the order of its
// table. They sit in a file of their own so that value-labels.ts stays within its size.

/** The sets of glossary section 4.1 of the event types and their sheets, by type name: code value, UI label. */
export const TAXONOMY_VALUE_LABELS = {
  DocumentationDifficulty: [
    ['easy', 'Easy'],
    ['medium', 'Medium'],
    ['hard', 'Hard'],
  ],
  EventTypeLinkMark: [
    ['to_requalify', 'To requalify'],
    ['to_distribute', 'To distribute'],
  ],
  TypeRejectionReason: [
    ['not_clean', 'Not clean'],
    ['not_datable', 'Not datable'],
    ['duplicate_of_existing_type', 'Duplicate of an existing type'],
    ['out_of_scope', 'Out of scope'],
    ['other', 'Other'],
  ],
  // The value `entered` has no label: the sheet shows the reason that the owner typed.
  TypeWithdrawalReasonKind: [
    ['merged_into', 'Merged into {type}'],
    ['split_into', 'Split into {types}'],
  ],
  SubstantiveChangeScope: [
    ['broadens', 'Broadens the type'],
    ['narrows', 'Narrows the type'],
    ['both', 'Both'],
  ],
  TypeSheetChangeKind: [
    ['formal', 'Formal change'],
    ['substantive', 'Substantive change'],
    ['criterion_switch', 'Criterion switch changed'],
  ],
  ExplorationMode: [
    ['general', 'General'],
    ['targeted', 'Targeted'],
  ],
  SourceDropCause: [
    ['incomplete_address', 'Not a complete article address'],
    ['home_page', 'Home page'],
    ['disallowed_domain', 'Disallowed domain'],
    ['publication_date_missing', 'Publication date missing'],
    ['publication_date_malformed', 'Publication date malformed'],
    ['publication_date_in_future', 'Published after the import day'],
  ],
} as const;
