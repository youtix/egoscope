/**
 * The fixed sentences of 09 Alert sheet in English (glossary section 7), by name, in
 * commented groups, one per screen or task, each naming the requirements it serves.
 */
export const alertsSentences = {
  // The standing notice that ends every alert sheet (ALE-17)
  standingNotice:
    'This sheet describes past games. It does not predict the next game and is not a betting recommendation.',

  // The sensitivity, expected-game, caveats and outcome sections of the sheet (ALE-09 to
  // ALE-16, ALE-19, ALE-24, ALE-27, CL-ALE-02, CL-ALE-03, record 0016): their headings; the
  // mention of a profile that changed since issue; the direction written in full, a
  // decrease as an increase, and the sentence of an inconclusive profile, {player} being
  // his name; the
  // time remaining before the expected game, the game measured unless he is absent, and
  // why the expected game is the next one when the reference date follows tonight's
  // tip-off; one sentence per caveat kind, the direction caveat in its two forms; the
  // excluded cases of a profile and the link to the case of an outcome
  sensitivityHeading: 'Sensitivity to this type',
  profileChangedSinceIssue: 'Profile changed since issue',
  playedBelowAverage:
    'in the past, after this type of event, {player} played on average below his season average',
  playedAboveAverage:
    'in the past, after this type of event, {player} played on average above his season average',
  noReactionShown: 'past cases do not show that {player} reacts to this type of event',
  timeRemaining: 'Time remaining',
  measuredUnlessAbsent: 'Unless {player} is absent, this is the game measured for this event.',
  referenceAfterTipOff:
    "The reference date of this event falls after the tip-off of the team's game that day, so the expected game is the next one.",
  expectedGameUnknown: 'Expected game unknown',
  caveats: 'Caveats',
  smallSampleCaveat:
    "The measure that applies, the player's profile or the general trend, rests on fewer cases than the threshold or has a low profile confidence.",
  oppositeEffectPossible:
    'an opposite effect remains possible and would be measured and counted the same way',
  effectEitherWay: 'the effect, if any, can go either way',
  knownContextCaveat: 'Context known before the game could make the case doubtful.',
  severalEventsCaveat:
    'Several events come before the same game, so their effects cannot be separated.',
  confidenceNearThresholdCaveat:
    'The detection confidence of this event is below the detection threshold plus the vigilance margin, so the event deserves a check and can be dismissed.',
  datingToVerifyCaveat:
    'The article places the fact before its own publication, and a game may have been played in between: while the mark stays, the case is not counted.',
  incompleteOrEarlierVersionCaveat:
    'The profile is incomplete, or rests in part on an earlier version of the type sheet.',
  lateSheetCaveat: 'known after tip-off: this sheet could not be read before the game',
  typeNotCoveredCaveat:
    "The player's backtest does not cover this type, so the sheet shows the general trend of the type and a supplementary request asks for it.",
  confounderNotSeparableCaveat:
    'A doubtful-case criterion is switched off for this type, so the effect cannot be separated from the confounder it covers.',
  excludedCases: 'Excluded',
  outcome: 'Outcome',
  openCase: 'Open the case',

  // The alert history screen (IHM-33, IHM-49, IHM-56, ALE-22, ALE-28): the filter of the
  // late sheets and the button that applies the filters; the count of the sheets shown over
  // the total, and the total alone while no filter applies; why a canceled sheet is; what
  // each section says when it holds no sheet, and the list that the filters empty
  lateSheetsOnly: 'Late sheets only',
  showSheets: 'Show the alert sheets',
  sheetsShown: '{k} {k|alert sheet|alert sheets} of {total}',
  sheetTotal: '{total} {total|alert sheet|alert sheets} in all',
  cancellationReason: 'Reason',
  noOpenSheet:
    'No open sheet in this list: a sheet is open while one of its events awaits its game.',
  noClosedSheet:
    'No closed sheet in this list: a sheet closes once the cases of its events are measured, excluded or not measurable.',
  noCanceledSheet:
    'No canceled sheet in this list: a sheet is canceled when none of its events still counts for this player.',
  noSheetToShow: 'No alert sheet to show',
  noSheetMatches: 'No alert sheet matches these filters: clear them to see every sheet.',

  // The open alert sheets of Home (IHM-19, CL-IHM-22): the block's heading, which also names
  // its list
  openSheetsOfHome: 'Open alert sheets',

  // The dated updates of the sheet (ALE-20 to ALE-23, ALE-25, ALE-27, ALE-28, ALE-31,
  // CL-ALE-12, CL-ALE-20): the block's heading, which also names its list; why the expected
  // game changed or was unknown until then, and its earlier start; what an attachment
  // correction changed; the two statuses of a change; the value of the outcome that a
  // change replaced, or that there was none
  updates: 'Updates',
  whyGameChanged: 'Why it changed',
  whyGameUnknown: 'Why it was unknown',
  startBeforeChange: 'Start before this change',
  eventPlayerCorrected: 'The player of the event was corrected.',
  eventTypeCorrected: 'The type of the event was corrected.',
  eventMerged: 'The event was merged with another event.',
  sheetStatusChange: 'The sheet went from {from} to {to}.',
  valueBeforeChange: 'Value before this change',
  noValueBefore: 'No value',
  noStatusBefore: 'No status',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
