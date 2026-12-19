/**
 * The fixed sentences of 02 Event taxonomy in English (glossary section 7), by name, in
 * commented groups, one per screen or task, each naming the requirements it serves.
 */
export const taxonomySentences = {
  // Appended to the dating rule of a sheet that has a coverage threshold, wherever the
  // sheet is sent, {N} distinct outlets within {D} days, "day" when D is 1 (CL-TAX-14, TAX-33)
  coverageThreshold: 'Coverage threshold: {N} distinct outlets within {D} {D|day|days}.',

  // The Types screen (IHM-31, TAX-10, TAX-15, CL-TAX-20): the number of types of a state,
  // the label of a type's origin (the labels of its values, the EventTypeOrigin set of
  // glossary section 4.1, come from `valueLabel`), and the mark of the dating rule of a
  // calendar-derived type
  typeCount: '{k} {k|type|types}',
  origin: 'Origin',
  derivedFromCalendar: 'derived from the calendar',

  // The versions block of the type sheet: its titles, the facts of a version and of a
  // history entry, and the empty and failure states (TAX-20, TAX-21, TAX-26, CL-TAX-06,
  // CA-TAX-14, IHM-56)
  versionsTitle: 'Versions',
  changeHistoryTitle: 'Change history',
  versionDate: 'Date',
  versionReason: 'Reason',
  changeKind: 'Kind of change',
  countConforms: 'Conforms to the new version',
  countReassigned: 'Reassigned to another validated type',
  countErased: 'Erased',
  countSupplements: 'Supplementary requests proposed',
  noVersionTitle: 'No version yet',
  noVersionProposed:
    'A proposal has no version: the first one is created when you validate the type.',
  noVersionRejected:
    'A rejected proposal was never validated, so it has no version. Reopen it to validate it.',
  validateTypeAction: 'Validate this type',
  noChangeTitle: 'No change recorded yet',
  noChangeReason:
    'Every change you save to a validated sheet is recorded here, with its date, its kind, its reason and the content before and after.',
  versionsUnavailable: 'The versions could not be read: reload the screen to try again.',

  // The kinds of a version, the scopes of a substantive change and the kinds of an entry
  // of the change history (TAX-20, TAX-21, TAX-22, TAX-27, CL-TAX-06, CL-TAX-17)
  versionKindValidation: 'Validation',
  substantiveChange: 'Substantive change',
  versionKindMerge: 'Merge',
  scopeBroadens: 'Broadens the type',
  scopeNarrows: 'Narrows the type',
  scopeBoth: 'Both',
  changeKindFormal: 'Formal change',
  changeKindCriterionSwitch: 'Criterion switch changed',

  // The content before and after of a history entry, on demand: the fields of a sheet that
  // the change touched, with the value that a field has when it is empty, true or false
  // (TAX-21, CL-TAX-17)
  showContentChange: 'Show the content before and after',
  contentBefore: 'Before',
  contentAfter: 'After',
  fieldName: 'Name',
  fieldDefinition: 'Definition',
  fieldInclusionCriteria: 'Inclusion criteria',
  fieldExclusionCriteria: 'Exclusion criteria',
  fieldDatingRule: 'Dating rule',
  fieldKnownInAdvance: 'Known in advance',
  fieldExample: 'Example',
  fieldDocumentationDifficulty: 'Documentation difficulty',
  fieldCautionNotes: 'Caution notes',
  fieldIntimateSubject: 'Intimate subject',
  fieldCoverageThresholdOutlets: 'Coverage threshold, outlets',
  fieldCoverageThresholdDays: 'Coverage threshold, days',
  fieldCriterionSwitchedOff: 'Criterion switched off',
  difficultyEasy: 'Easy',
  difficultyMedium: 'Medium',
  difficultyHard: 'Hard',
  valueNone: 'None',
  valueYes: 'Yes',
  valueNo: 'No',

  // The eight points of the clean-and-datable checklist that the validation screen asks the
  // owner to confirm one by one, in the order of the spec, the dating point in its press
  // form or, for a calendar-derived type, its schedule form (TAX-04 to TAX-07, TAX-12,
  // CL-TAX-20); `checklistFor` of the taxonomy gives the points of a type
  checklistPublicFact: 'The type is recognized by a public, observable fact.',
  checklistYesOrNo: 'The criteria allow a yes-or-no decision.',
  checklistSingleType: 'No fact belongs both to this type and to another validated type.',
  checklistPlayerByName: 'The fact targets a player by name.',
  checklistIndependentOfGame: 'No criterion depends on the measured game.',
  checklistDatingPress:
    'The dating rule gives a single reference date, established by a dated press source.',
  checklistDatingSchedule:
    'The dating rule gives a single reference date, established by the schedule.',
  checklistDifficultyGiven: 'The documentation difficulty is given.',
  checklistNoRealPerson: 'The example names no real person.',

  // The sheet fields and the checklist that the edit, merge, split and validation screens
  // share (TAX-01, TAX-12, CL-TAX-14, CL-TAX-17, ADR 0016): the legend of the checklist,
  // the hint of the coverage threshold, and the error of each field or point that an
  // operation refuses; the bounds are written by `formatCount`
  checklistTitle: 'Clean and datable checklist',
  sheetThresholdHint:
    'Leave both empty for no threshold, or give {minOutlets} to {maxOutlets} distinct outlets within {minDays} to {maxDays} days.',
  sheetNameRequired: 'Enter a name for the type.',
  sheetNameNoLettersOrDigits:
    'Enter a name with at least one letter or digit, from which the type gets its identifier.',
  sheetElementRequired: '{field} is needed for a validated type: fill it in.',
  sheetThresholdOutOfRange:
    'Give the coverage threshold in whole numbers, {minOutlets} to {maxOutlets} outlets within {minDays} to {maxDays} days, or leave both empty.',
  sheetCriterionNotOffered:
    'Co-occurring cases are not counted as doubtful at the moment, so they cannot be switched off: choose another criterion or none.',
  sheetChoiceUnknown: 'Choose one of the values in the list.',
  checklistPointUnconfirmed: 'Confirm this point before you go on: {point}',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
