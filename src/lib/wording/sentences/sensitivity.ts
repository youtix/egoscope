/**
 * The fixed sentences of 08 Sensitivity and verdict in English (glossary section 7), by
 * name, in commented groups, one per screen or task, each naming the requirements it
 * serves.
 */
export const sensitivitySentences = {
  // Every general trend shown, beside a profile or on its own (SEN-30)
  generalTrendReminder: 'The general trend describes all observed players, not any one of them.',

  // A profile under the case threshold of H-03, {n} being the threshold in force, and
  // "case" agreeing with the count {k}, "1 valid case" (SEN-31, CL-SEN-15, CL-TEL-16)
  inconclusiveForPlayer:
    'inconclusive for this player ({k} valid {k|case|cases} of the {n} needed)',
  generalTrendTitle: 'general trend of the type, does not describe this player',

  // The figures of ui/figures (SEN-38, SEN-39, IHM-45, IHM-47): the mean gap's label;
  // its plausible range, as the example of 08 writes it, "from +0.09 to +1.51"; the
  // valid-case count; a verdict's level and its written direction, "possible,
  // increase" (glossary section 7.2, SEN-23, SEN-24); the profile confidence (SEN-25);
  // a proportion as counts below the case number of SEN-39, "5 of 7" (CL-SEN-21)
  meanGap: 'Mean gap',
  rangeBounds: 'from {low} to {high}',
  validCaseCount: '{k} valid {k|case|cases}',
  inconclusive: 'inconclusive',
  possible: 'possible',
  probable: 'probable',
  increase: 'increase',
  decrease: 'decrease',
  levelAndDirection: '{level}, {direction}',
  lowConfidence: 'Low',
  mediumConfidence: 'Medium',
  highConfidence: 'High',
  proportionAsCounts: '{k} of {m}',

  // The general-trend block of the type sheet (IHM-31, IHM-56, SEN-19, SEN-28): the label
  // of the count of distinct players and of the archived mark, the link to the trend screen,
  // and the empty states of a type with no trend, each saying why: a validated research type
  // with no case, which leaves the action that fills it to the screen, "Request a backtest";
  // a validated calendar-derived type, whose events come from the calendar (BKT-02,
  // CL-BKT-03); a proposed, a rejected and a withdrawn type, which no backtest fills (TAX-31)
  distinctPlayers: 'Players',
  archived: 'Archived',
  openGeneralTrend: 'Open the general trend',
  noCaseForType: 'No case for this type yet',
  noCaseForTypeReason:
    "No event of this type has been found yet, so there is no case and no trend. A backtest looks for a player's past events.",
  noCaseForCalendarTypeReason:
    'Its events come from the calendar of the followed players, not from a backtest: they appear once a followed player has such a game.',
  noTrendForType: 'No trend for this type',
  noTrendProposed:
    'A proposed type serves no calculation until you validate it, so it has no case and no trend.',
  noTrendRejected: 'A rejected type serves no calculation, so it has no case and no trend.',
  noTrendWithdrawn: 'This type is withdrawn and holds no case, so it has no trend.',

  // The notices and the warning of the general-trend block (IHM-48, SEN-36, CL-SEN-13,
  // CL-SEN-16): a recalculation or a wait for statistics, with the date of the last complete
  // values shown beside it; the permanent warning of a criterion switched off for the type,
  // {criterion} being the label that `valueLabel('DoubtfulCaseCriterion', …)` gives it
  // (glossary section 4.1)
  recalculationInProgress: 'Recalculation in progress',
  awaitingStatistics: 'Awaiting statistics',
  lastCompleteValuesOf: 'Last complete values of {date}',
  criterionSwitchedOff:
    'Criterion switched off for this type: {criterion}. The effect cannot be separated from it.',

  // The profiles block of the player page (IHM-23, SEN-19, SEN-46, CL-SEN-03, CL-SEN-22):
  // the summary line, which counts the profiles by verdict level, those below the case
  // threshold and the types not covered; the link that opens each profile; the coverage
  // warnings; the mentions of a calendar-derived profile (CL-JOU-16, CL-JOU-18,
  // CL-STA-24); and the label of the count of cases on an earlier sheet version
  profilesSummary:
    '{probable} probable, {possible} possible, {inconclusive} inconclusive, {below} below the case threshold, {notCovered} {notCovered|type|types} not covered by the backtest',
  openProfile: 'Open the profile of {type}',
  typeNotCovered: 'type not covered by the backtest',
  incompleteProfile: 'incomplete profile',
  birthdayNotRecorded: 'birthday not recorded: no birthday events',
  birthdayCountedFrom: 'Birthday games are counted from the {season} season on.',
  teamHistoryFrom: 'Team history starts with the {season} season.',
  earlierVersionCases: 'Cases on an earlier version',

  // The case detail (IHM-25, IHM-46, IHM-52, SEN-16 to SEN-18, CL-SEN-11, CL-VUE-15):
  // the labels of its facts, as glossary sections 3.3, 3.6 and 3.7 give them, which the
  // event page reads too for the facts it shares (IHM-67, CL-IHM-21); the
  // mentions of glossary section 7.2; where a source was published, the opponent of the
  // measured game by his team's full name, the link to the event's sheet (IHM-67) and
  // the games of the baseline; the status a manual decision found (SEN-17); a history
  // entry that lost its game (CL-SEN-12); and the values that triggered each criterion
  // (SEN-11 to SEN-15, SEN-06), "case" and "game" agreeing with their counts
  caseOrigin: 'Origin',
  caseStatus: 'Status',
  statusReason: 'Reason',
  sources: 'Sources',
  referenceDate: 'Reference date',
  returnFromInjury: 'Return from injury',
  gameStakes: 'Game stakes',
  gameScore: 'Game Score',
  minutesPlayed: 'MIN',
  season: 'Season',
  baselinePhase: 'Baseline',
  seasonMean: 'Mean',
  seasonStandardDeviation: 'SD',
  criteriaMet: 'Criteria met',
  notEvaluable: 'Not evaluable',
  flaggedForReview: 'Flagged for review',
  manualDecision: 'Manual decision',
  comment: 'Comment',
  caseHistory: 'History',
  changeCause: 'Cause',
  noMeasuredGame: 'No measured game',
  roundedMinutes: 'rounded minutes',
  partialBaseline: 'partial',
  uncertainPrecedence: 'uncertain precedence',
  coOccurringMention: 'co-occurring',
  noEjectionReported:
    'The stats source does not report ejections, so an ejection is flagged only if you notice it.',
  publishedOn: 'Published {date}',
  againstTeam: 'against {location} {name}',
  openTheEvent: 'Open the event',
  baselineGames: '{k} {k|game|games}',
  statusBeforeDecision: 'Status before the decision: {status}',
  playingTimeValues: '{minutes} minutes played, under the threshold of {threshold}',
  injuryReturnFlaggedValues: 'Return from injury: {value}',
  injuryReturnCalculatedValues:
    '{k} team {k|game|games} missed in a row before the game, {m} of them without a box score',
  gameStakesFlaggedValues: 'Game stakes: {value}',
  playInGameValues: 'A play-in game',
  eliminationGameValues: 'A playoff game that eliminates one of the two teams',
  playoffGameValues: 'A playoff game',
  opponentRecordValues: "The opponent's record this season: {w} {w|win|wins}, {l} {l|loss|losses}",
  previousOpponentRecordValues:
    "The opponent's final record last season: {w} {w|win|wins}, {l} {l|loss|losses}",
  coOccurringValues: 'Same game as a case of {type}',
  // The game a calendar-derived event is derived from, in place of its sources: its two
  // teams by their full names, and the basis of the derivation, his recorded birthday or
  // his last game for the former team, named when its name is stored, on the case sheet
  // and on the event page (CL-VUE-15, CL-IHM-21)
  gameTeams: '{awayLocation} {awayName} at {homeLocation} {homeName}',
  birthdayBasis: 'His recorded birthday: {date}',
  formerTeamBasis: 'His last game for {location} {name}: {date}',
  formerTeamBasisUnnamed: 'His last game for his former team: {date}',

  // The facts of a profile that the alert sheet takes as they are (ALE-09, SEN-20, SEN-25):
  // the reasons of a lower confidence, the case threshold its calculation applied and the
  // date of its calculation
  whyLower: 'Why lower',
  caseThreshold: 'Case threshold',
  lastCalculation: 'Last calculation',

  // The profile detail (IHM-24, IHM-48, IHM-51, SEN-20, SEN-26, SEN-27, SEN-33, SEN-39,
  // SEN-43, SEN-46, CL-SEN-13, CL-SEN-15), beside the facts of a profile of the group above:
  // the labels of its tally and of the events that left it; the valid cases above and below
  // zero; its dispersion, expected noise and a figure that the cases do not define, written
  // as a dash; each case without which a fragile verdict no longer holds, by its number; its
  // checks, with the sentence that says what the verdict of the control would be
  // (CL-SEN-32); the date of the last parameter change; and the warning of a profile whose
  // every case is excluded for unusual stakes
  tally: 'Tally',
  tallyEvents: 'Events',
  tallyCases: 'Cases',
  groupedEvents: 'Grouped events',
  validCases: 'Valid cases',
  leftTheTally: 'Left the tally',
  aboveZero: 'Above zero',
  belowZero: 'Below zero',
  lowConfidenceCases: 'Cases on low-confidence events',
  dispersion: 'Dispersion',
  expectedNoise: 'Expected noise',
  undefinedFigure: '—',
  verdictHoldsWithoutCase: 'The verdict no longer holds without case {case}.',
  checks: 'Checks',
  includingExcludedCases: 'Including excluded cases',
  controlVerdict: 'The verdict would be {verdict}.',
  dependsOnManualExclusions: 'Verdict depends on manual exclusions',
  lastParameterChange: 'Last parameter change',
  allExcludedForUnusualStakes: 'all cases are excluded for unusual stakes',

  // The profile list (IHM-49, SEN-41, IHM-56, CL-IHM-25, CL-SEN-20): the option of each
  // filter that applies none and the button that applies them; the name of the move between
  // the pages of the list (IHM-18); the shares of the evaluated pairs that chance alone would
  // make at least possible and probable, as `formatChanceShare` writes them; the active
  // filters, joined two by two inside the summary '3 "probable" profiles of 41', and the total
  // alone while no filter applies; and the empty list, which says why it is empty and which
  // action fills it
  allVerdicts: 'All verdicts',
  allPlayers: 'All players',
  allTypes: 'All types',
  showProfiles: 'Show the profiles',
  profilePages: 'Pages of the profiles',
  chanceShares: 'Shares chance alone would produce: {n} at least possible, {m} probable.',
  activeFilters: '{filters} and {filter}',
  profileTotal: '{total} {total|profile|profiles} in all',
  noProfileToShow: 'No profile to show',
  noProfileMatches: 'No profile matches these filters: clear them to see every profile.',
  noProfileYet:
    'A profile appears once a followed player has an event of a validated type: request a backtest from his page.',

  // The case list and the verdict history of a profile or a trend (IHM-24, IHM-46, IHM-48,
  // IHM-56, SEN-37, SEN-40, CA-IHM-11), beside "Valid cases" and the labels of the case
  // detail: the headings of the other three groups; the sentence of an empty group; the
  // origin filter, its option of every origin, its button and the cases it leaves of the
  // total, "2 "Historical" cases of 10"; the list that a filter empties, and why; the
  // heading of the verdict history; and why a history is empty
  excludedCases: 'Excluded cases',
  notMeasurableCases: 'Cases not measurable',
  awaitingGameCases: 'Cases awaiting their game',
  emptyCaseGroup: 'No case in this group.',
  caseOriginFilter: 'Cases by origin',
  allOrigins: 'All origins',
  showTheCases: 'Show the cases',
  casesOfOrigin: '{k} "{origin}" {k|case|cases} of {total}',
  noCaseOfOrigin: 'No case of this origin',
  noCaseOfOriginReason: 'No case has the origin you chose. Clear the filters to see every case.',
  verdictHistory: 'Verdict history',
  noVerdictChange:
    'Neither the verdict nor the profile confidence has changed since the first calculation. A later calculation that changes one of them adds a line here.',

  // The general trend screen (SEN-28, SEN-46, CL-SEN-30), beside the facts of a profile and
  // the reminder of every trend: the label of the valid cases of the player who brings the
  // most, written as a share of the trend's, as glossary section 3.7 names it; and the label
  // of the count of the players whose profile is incomplete
  topContributorShare: 'Largest share from one player',
  incompleteProfiles: 'Players with an incomplete profile',

  // The case decisions, on the case detail (SEN-16, SEN-17, IHM-25, CL-IHM-18, CL-SEN-11):
  // the form that excludes a measured case or reinstates an excluded one, or why a case in
  // another state takes no decision; its reminder that no reason concerns performance,
  // {reason} being the label of the one that requires a comment; what each decision answers,
  // and each refusal with what to put right, {status} being the label of the case's status;
  // and "Keep as it is" on a review flag not looked at
  yourDecision: 'Your decision',
  caseTakesNoDecision:
    'No decision is possible on this case as it stands: only a measured case can be excluded, and only an excluded one reinstated.',
  decisionReminder:
    'No reason concerns his performance: a case is never excluded or reinstated because of how he played.',
  decisionCommentHint: 'Required for the reason "{reason}": say in a few words why.',
  excludeTheCase: 'Exclude the case',
  reinstateTheCase: 'Reinstate the case',
  caseExcluded: 'Case excluded: your decision is recorded, and his profile is calculated again.',
  caseReinstated:
    'Case reinstated: your decision is recorded, and his profile is calculated again.',
  caseNotExcluded: 'The case was not excluded',
  caseNotReinstated: 'The case was not reinstated',
  decisionReasonMissing: 'Choose a reason for the decision from the list.',
  decisionCommentMissing: 'Write a comment: this reason requires one.',
  decisionCommentTooLong:
    'The comment of the decision has {length} characters, more than the maximum of {max}: shorten it.',
  decisionCommentQuotationMark:
    'The comment of the decision contains a quotation mark ({character}): remove it.',
  decisionNotPossible:
    'The status of this case is now "{status}", which does not allow this decision: reload the screen to see it.',
  decisionUnavailable: 'The app cannot save this decision right now: try again in a few minutes.',
  flagsToReview: 'Flags to look at',
  keepFlagHint:
    'Once you have looked at a flag, you can keep the case as it is: the flag stays on the case, and its item leaves the to-do list.',
  keepAsItIs: 'Keep as it is',
  flagKept: 'Case kept as it is: the flag stays on it, and its item has left the to-do list.',
  flagNotKept: 'The case was not kept as it is',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
