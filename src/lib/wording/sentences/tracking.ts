/**
 * The fixed sentences of 10 Automatic tracking and validation in English (glossary
 * section 7), by name, in commented groups, one per screen or task, each naming the
 * requirements it serves.
 */
export const trackingSentences = {
  // The rows of the validation table (IHM-35, SUI-24 to SUI-27, CL-SUI-08, CL-SUI-15): the
  // summary of a closed row, its name and its assessment, "Overall, assessment: undecided"; a
  // category count beside its chance-expected count, as two counts below the case number of
  // SEN-39, "6 of 12, 4.8 expected by chance", and with its percentage from it on; the labels
  // of the gaps, the mean gap in the forecast direction with the number of cases with a gap
  // that it rests on, "12 cases with a gap"; the four assessments, in the lower-case form
  // that a text holds (glossary section 7.2), and, below the minimum of SUI-26, {n} being
  // the minimum in force, the sentence that stands in their place. The set `RowAssessment`
  // stays out of `VALUE_LABELS`: the table writes an assessment only inside a text, never
  // as the capitalized UI label of section 4.1, and the sentence beside it has no such
  // label; `value-labels.test.ts` ties each form to its 4.1 label (SUI-27)
  rowSummary: '{name}, assessment: {assessment}',
  categoryAgainstChance: '{k} of {m}, {e} expected by chance',
  categoryShareAgainstChance: '{k} of {m} ({share}), {e} expected by chance',
  meanGapInForecastDirection: 'Mean gap in forecast direction',
  gapCaseCount: '{k} {k|case|cases} with a gap',
  announcedGap: 'Announced gap',
  confirmedAssessment: 'confirmed',
  confirmedWeakerAssessment: 'confirmed, weaker effect than announced',
  refutedAssessment: 'refuted',
  undecidedAssessment: 'undecided',
  tooFewTrackedCases: 'too few tracked cases to conclude ({k} of {n})',

  // The separate parts of a row of the validation table (SUI-17, SUI-25, CL-SUI-10,
  // CL-SUI-16): their heading; the cases recorded after tip-off; the heading of the three
  // post-tip-off counts and the regrouping exits of the first; the cases with a provisional
  // gap
  countedApart: 'Counted apart',
  recordedAfterTipOff: 'Recorded after tip-off',
  afterTipOff: 'After tip-off',
  groupedIntoAnotherCase: '{n} grouped into another case after tip-off',
  provisionalGapCases: 'Cases with a provisional gap',
  // The tracking block of the case detail (SUI-03, SUI-06, SUI-08, SUI-09, SUI-17, SUI-19,
  // SUI-21, SUI-22, CL-SUI-19): the labels of the facts of a tracked case, the note that its
  // expected game is no more than expected, the case with no game to expect, the headings
  // of the forecast versions, the category history, the transmitted results and the
  // decisions after tip-off, and the category of a case that left the measured status
  trackedCreated: 'Created',
  trackedRecording: 'Recording',
  expectedGame: 'Expected game',
  expectedGameNote: 'Expected only: the measured game is set once the game has been played',
  noExpectedGame: 'No upcoming game in the calendar',
  forecastSource: 'Forecast source',
  forecastLevel: 'Level',
  forecastDirection: 'Direction',
  forecastCases: 'Cases',
  forecastVersions: 'Forecast versions',
  categoryHistory: 'Category history',
  noCategory: 'None, the case left the measured status',
  transmittedResults: 'Transmitted results',
  postTipOffDecisions: 'Decisions after tip-off',

  // The alerts and tracking blocks of the player page (IHM-22, IHM-56, SEN-21, CL-IHM-22,
  // CL-IHM-27): the number of an alert sheet on its line, the title of the empty alerts
  // block, the title of the tracking block, its empty state, and the heading of what his
  // tracked cases say of each of his profiles, in the view of tracked cases only
  sheetNumber: 'Sheet no. {n}',
  noAlertSheetYet: 'No alert sheet yet',
  trackedCases: 'Tracked cases',
  noTrackedCaseYet: 'No tracked case yet',
  noTrackedCaseReason:
    'a case is tracked when an event of the player is detected, or derived from the calendar before its game',
  trackedOnlyProfiles: 'Profiles from tracked cases only',

  // The validation table screen (IHM-35, IHM-51, IHM-56, SUI-23, SUI-28, CL-SUI-04,
  // CL-SUI-11, CL-SUI-20): what stands for the date of the last parameter change before any;
  // the heading of the reading rules and the three rules; the button of the filter; the
  // active filter with the rows it shows of all of them, and what stands for the row of a
  // player and a type that have none together; the title and the reason of a table without a
  // measured tracked case; the heading of the rows that are not archived; the name of the row
  // of a player and a type; and the heading of the late sheets of a row
  noParameterChange: 'No change yet',
  readingRules: 'How to read this table',
  ruleSmallerGap:
    'Even if the effect is real, the gap of tracked cases will usually be smaller than the announced gap, because the profiles kept are partly those chance favored.',
  ruleManyRows: 'With many rows, some will look confirmed by chance.',
  ruleOverallRowFirst: 'The overall row is the first to gather enough cases to say anything.',
  showRows: 'Show the rows',
  filteredRows: 'Filtered by {filter}: {k} of {total} rows, the overall rows included',
  noPairRow:
    '{player} and {type} have no row together yet: one appears with their first tracked case.',
  noMeasuredCaseYet: 'No measured tracked case yet',
  noMeasuredCaseReason:
    'The table fills by itself: detection or the calendar gives a followed player a new event, and his next game measures its case.',
  currentRows: 'Current rows',
  pairName: '{player}, {type}',
  lateSheets: 'Late sheets',
  // An area adds its groups above this line, one commented group per screen or task.
} as const;
