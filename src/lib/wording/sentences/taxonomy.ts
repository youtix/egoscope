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
  unconfirmedPoint: 'Confirm this point before you go on: {point}',

  // The exploration how-to of the exploration screen (IHM-31, TAX-16, TAX-17, CL-TAX-04,
  // CL-TAX-05, CL-DSN-17, IHM-58): the choice of the mode and of what a targeted exploration
  // deepens; the prompt, its copy and the four steps of the round trip; the paste of the
  // response; its preview, with the missing elements, the possible duplicates and how close
  // they are, the illustration sources and the elements that a targeted proposal takes over;
  // and the outcome or the refusal of a confirmation and of an abandon
  exploreModeLegend: 'Mode',
  exploreModeHint: 'General looks for new types; targeted deepens one proposal or one idea.',
  exploreAimLabel: 'What to deepen',
  exploreAimHint: 'Used in targeted mode only.',
  exploreAimIdea: 'An idea of my own',
  exploreIdeaLabel: 'Idea, in one sentence',
  exploreIdeaHint: 'Used in targeted mode when you deepen an idea of your own.',
  exploreGeneratePrompt: 'Generate the prompt',
  explorePromptFailedTitle: 'The prompt could not be generated',
  exploreIdeaRequired: 'Describe your idea in one sentence, or choose a proposal to deepen.',
  exploreProposalGone: 'This proposal no longer exists: choose another one, or deepen an idea.',
  exploreNotProposed: 'This type is no longer a proposal: choose another one, or deepen an idea.',
  exploreUnavailable: 'The app cannot reach its database right now: try again in a few minutes.',
  explorePromptLabel: 'Prompt',
  exploreCopyPrompt: 'Copy the prompt',
  explorePromptCopied: 'Prompt copied',
  exploreCopyRefused:
    'Your phone did not allow copying. Press and hold the prompt, then choose Copy.',
  exploreHowToTitle: 'How it works',
  exploreHowToCopy: 'Copy the prompt.',
  exploreHowToRun: 'Paste it into your research AI and run the research.',
  exploreHowToCopyAnswer: 'Copy the whole answer of the AI.',
  exploreHowToPasteBack: 'Come back here and paste it below.',
  exploreResponseTitle: 'Exploration response',
  exploreCheckResponse: 'Check the response',
  explorePasteFirst: 'Paste the response first.',
  exploreCheckFailedTitle: 'The response could not be read',
  explorePreviewTitle: 'Preview',
  exploreNoTypeProposed:
    'The AI proposed no type, so there is nothing to create. Generate the prompt again to run another exploration.',
  exploreProposedType: 'Proposed type {n}',
  exploreTickType: 'Create a proposal from this type',
  exploreNoName: 'This type has no name, so it cannot become a proposal.',
  exploreMissingElements: 'Missing elements',
  exploreIncompleteNote:
    'A proposal with missing elements can be created, but validated only once its sheet is complete.',
  explorePossibleOverlaps: 'Possible overlaps',
  exploreIllustrationSources: 'Illustration sources',
  exploreNoSource: 'No illustration source.',
  exploreSourceDropped: 'Source {n} dropped: {cause}',
  exploreSourceOutletOrTitleMissing: 'Outlet or title missing in source {n}',
  exploreDuplicatesTitle: 'Possible duplicates',
  exploreNoDuplicate: 'No possible duplicate.',
  closeNames: 'Close names',
  closeDefinitions: 'Close definitions',
  closeNamesAndDefinitions: 'Close names and definitions',
  exploreThisType: 'This proposed type',
  exploreExistingType: 'Existing type',
  exploreNoDefinition: 'No definition',
  exploreResponseWarnings: 'About the whole response',
  exploreCopyIntoProposal: 'Copy into the proposal',
  exploreCreateTicked: 'Create the ticked proposals',
  exploreCreateAndCopy: 'Create the ticked proposals and copy the chosen elements',
  exploreNothingChosen: 'Tick at least one type to create, or abandon the preview.',
  exploreNothingChosenTargeted:
    'Tick a type to create or an element to copy, or abandon the preview.',
  exploreCreateFailedTitle: 'Nothing was saved',
  exploreNotInResponse:
    'Proposed type {n} cannot be saved from this response: check the response again, then tick again.',
  exploreNameRefused:
    'Proposed type {n} cannot become a proposal: its name needs at least one letter or digit.',
  exploreTargetRefused:
    'The proposal cannot take these elements as they stand: untick them, then try again.',
  exploreCreated: '{k} {k|proposal|proposals} created',
  exploreElementsCopied: 'The chosen elements were copied into the proposal.',
  exploreAbandonPreview: 'Abandon the preview',
  exploreAbandonTitle: 'Abandon this preview?',
  exploreAbandonDescription:
    'The pasted response is deleted from this device and from the app, and nothing is created.',
  exploreKeepPreview: 'Keep the preview',
  exploreAbandonContinue: 'Continue abandoning',
  exploreAbandoned: 'Preview abandoned: the pasted response is discarded.',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
