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
  RequalificationChoice: [
    ['conforms', 'Conforms to the new version'],
    ['reassigned', 'Reassigned to another validated type'],
    ['non_conforming', 'Does not conform'],
  ],
  EventTypeLinkMark: [
    ['to_requalify', 'To requalify'],
    ['to_distribute', 'To distribute'],
  ],
} as const;
