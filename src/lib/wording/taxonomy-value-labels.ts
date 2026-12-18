// The sets of glossary section 4.1 that the exploration screen shows (02 Event taxonomy),
// in the shape of `VALUE_LABELS`, which takes them whole: each set by the glossary's type
// name, with the UI label of each value in the order of its table. They sit in a file of
// their own so that value-labels.ts stays within its size.

/** The sets of glossary section 4.1 of the event taxonomy's screens, by type name: code value, UI label. */
export const TAXONOMY_VALUE_LABELS = {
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
