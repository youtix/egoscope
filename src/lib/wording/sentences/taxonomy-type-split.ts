/**
 * The fixed sentences of 02 Event taxonomy in English (glossary section 7) that only the
 * split screen reads, by name, in commented groups, one per screen or task, each naming the
 * requirements it serves. They are read under the keys of taxonomy.ts
 * (`taxonomy.<name>`), whose cap of lines they would pass.
 */
export const taxonomyTypeSplitSentences = {
  // The split screen, /types/[typeId]/split (TAX-29, CL-TAX-09, CL-TAX-20, CL-BKT-06,
  // CL-IHM-18): the type split and the link to its sheet; the introduction that names the
  // type sheet and the dating rule; the heading of each sheet by its position, its two
  // buttons; the one question on the broadening and its hint; the submit; the refusals of
  // the act, the sentence that names a refused sheet by its position, and why a type offers
  // no split; the result, with the new types listed one per line under it, and the link to
  // the events to distribute
  splitOpenOriginal: 'Open the sheet of this type',
  splitIntroSheets:
    'Write one for each new type, two or more: they are all validated in the same act, each after its checklist.',
  splitIntroDating:
    'Each new type is a research type: its events are dated by the press, as the rule of its sheet says.',
  splitSheetTitle: 'Sheet {n}',
  splitAddSheet: 'Add a sheet',
  splitRemoveSheet: 'Remove this sheet',
  splitSheetLimit: 'A split takes {max} sheets at most: remove one to add another.',
  splitCoversMore: 'The new types together cover more than this type',
  splitCoversMoreHint:
    'Check this when the new sheets take in facts that this type left out: the backtests already imported did not look for them, so a supplement is proposed for each player concerned.',
  splitSubmit: 'Split the type',
  splitNotDone: 'The type was not split',
  splitSheetRefused: 'Sheet {n} cannot be validated yet: put right what is listed below.',
  splitTooFewSheets: 'Write at least two sheets: a split gives two new types or more.',
  splitNotValidated: '{state} type: only a validated type can be split.',
  splitCalendarDerived:
    'This type is derived from the calendar, and such a type takes part in no split.',
  splitTypeGone: 'This type no longer exists: open the types list to choose another.',
  splitUnavailable: 'The app cannot split this type right now: try again in a few minutes.',
  splitDone: '{type} is withdrawn, split into these types:',
  splitToDistribute: '{n} {n|event|events} to distribute',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
