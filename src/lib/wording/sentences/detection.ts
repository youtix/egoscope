/**
 * The fixed sentences of 04 Event detection in English (glossary section 7), by name,
 * in commented groups, one per screen or task, each naming the requirements it serves.
 */
export const detectionSentences = {
  // The classification queue and its incident (DET-11, CL-DET-05).
  noKnownNextGame: 'No player of the waiting articles has a known next game.',
  // The detection journal (DET-55, DET-56, DET-25, CA-DET-33, CL-DET-07, CL-DET-15,
  // CL-DET-24, CL-DET-25, A-8): the list of the runs, its filter and its pages, and its empty
  // states (IHM-18, IHM-56); the start of a run; the
  // counters of an entry under their unit, per article, per fact and in calls, the calls
  // left while unknown; the quality indicators of a period, one block per model and one for
  // the owner's own classifications, and their empty states; the dismissal rate by band of
  // detection confidence, with its counts, and the label of that confidence (DET-25)
  journalRuns: 'Detection runs',
  journalShowRuns: 'Show the runs',
  journalPages: 'Pages of the detection journal',
  journalNoRuns: 'No run to show',
  journalNoRunMatches: 'No run started in this period: clear the filters to see every run.',
  journalNothingRun:
    'Detection has not run yet: each run of the detection or of the queue resumption adds an entry.',
  journalRunStarted: '{task}, started {at}',
  perArticle: 'Per article',
  articlesReceived: 'Articles received',
  articlesNotPrefilteredIn: 'Not prefiltered in',
  articlesClassified: 'Classified',
  articlesClassifiedWithoutFact: 'Classified without fact',
  articlesFailed: 'Failed classifications',
  articlesStillQueued: 'Still queued',
  perFact: 'Per fact',
  factsAttachedToExistingEvent: 'Attached to an existing event',
  factsBelowThreshold: 'Below threshold',
  factsBelowCoverageThreshold: 'Below the coverage threshold',
  factsOld: 'Old facts',
  factsAlreadyReportedByBacktest: 'Already reported by a backtest',
  proposalsSubmitted: 'Proposals submitted',
  occurrencesAdded: 'Occurrences added',
  descriptionsReplaced: 'Descriptions replaced',
  eventsCreated: 'Events created',
  calls: 'Calls',
  quotaCallsUsed: 'Quota used',
  quotaCallsLeft: 'Quota left',
  quotaLeftUnknown: 'Not known',
  qualityIndicators: 'Quality indicators',
  modelIndicators: 'Model {model}',
  ownClassifications: 'Your own classifications',
  dismissals: 'Dismissals',
  dismissalsByTipOff: '{reason}: {before} before tip-off, {after} after tip-off',
  corrected: 'Corrected',
  rescued: 'Rescued',
  noPeriodChosen: 'No period chosen',
  indicatorsNeedPeriod:
    'Choose the first and the last day of a period to see the quality indicators of the detection.',
  noIndicator: 'No indicator to show',
  noIndicatorInPeriod:
    'Nothing was detected, dismissed, corrected, rescued or proposed in this period: choose another period.',
  dismissalRateByBand: 'Dismissal rate by confidence band',
  detectionConfidenceLabel: 'Model self-assessment, not a probability.',
  band: 'Band',
  bandOrigin: 'Origin',
  dismissalRate: 'Dismissal rate',
  bandBounds: '{from}–{to} points',
  noDetectionConfidence: 'No detection confidence',
  bandDismissals: '{share} dismissed: {dismissed} of {events} {events|event|events}',
  noBand: 'No band to show',
  noBandInPeriod:
    'No event was created in this period, so no band holds one: choose a longer period.',
  // The model instructions screen, read only (DET-23, H-DET-03, CL-DET-08, IHM-71)
  instructionsVersion: 'Instructions version',
  instructionsText: 'Instructions given to the model',
  instructionsFixed:
    "These instructions cannot be changed in the app: they change only with the app's versions.",
  instructionsNotRead: 'The model instructions could not be read: try again in a moment.',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
