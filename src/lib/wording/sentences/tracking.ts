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
  // of the case categories and of the gaps, the mean gap in the forecast direction with the
  // number of cases with a gap that it rests on, "12 cases with a gap"; the four assessments
  // and, below the minimum of SUI-26, {n} being the minimum in force, the sentence that
  // stands in their place
  rowSummary: '{name}, assessment: {assessment}',
  categoryAgainstChance: '{k} of {m}, {e} expected by chance',
  categoryShareAgainstChance: '{k} of {m} ({share}), {e} expected by chance',
  confirmedCategory: 'Confirmed',
  refutedCategory: 'Refuted',
  neutralCategory: 'Neutral',
  noForecastCategory: 'No forecast',
  meanGapInForecastDirection: 'Mean gap in forecast direction',
  gapCaseCount: '{k} {k|case|cases} with a gap',
  announcedGap: 'Announced gap',
  confirmedAssessment: 'confirmed',
  confirmedWeakerAssessment: 'confirmed, weaker effect than announced',
  refutedAssessment: 'refuted',
  undecidedAssessment: 'undecided',
  tooFewTrackedCases: 'too few tracked cases to conclude ({k} of {n})',

  // The separate parts of a row of the validation table (SUI-17, SUI-25, CL-SUI-10,
  // CL-SUI-16): their heading; the cases recorded after tip-off; the three post-tip-off
  // counts, under their heading, the first with its regrouping exits; the cases with a
  // provisional gap
  countedApart: 'Counted apart',
  recordedAfterTipOff: 'Recorded after tip-off',
  afterTipOff: 'After tip-off',
  leftTheCounts: 'Left the counts',
  enteredTheCounts: 'Entered the counts',
  measuredGameChanged: 'Measured game changed',
  groupedIntoAnotherCase: '{n} grouped into another case after tip-off',
  provisionalGapCases: 'Cases with a provisional gap',
  // An area adds its groups above this line, one commented group per screen or task.
} as const;
