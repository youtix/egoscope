/**
 * The fixed sentences of 04 Event detection in English (glossary section 7), by name,
 * in commented groups, one per screen or task, each naming the requirements it serves.
 */
export const detectionSentences = {
  // The classification queue and its incident (DET-11, CL-DET-05).
  noKnownNextGame: 'No player of the waiting articles has a known next game.',
  // The classification of one article for one player by hand, in the queue and in the rescue
  // (DET-13, DET-49, DET-28, DET-58, CL-DET-10): the type field and its choice of no event,
  // then the events of that type that the article could join or a new one, the historical
  // event that reports the same fact, the mark of a possible duplicate, and the errors of the
  // fields, which name the player when a form asks several
  classifyType: 'Type of event that the article reports',
  classifyTypeFor: 'Type of event for {player}',
  classifyNoEvent: 'No event',
  classifyTypeMissing: 'Choose what the article reports from the list.',
  classifyTypeMissingFor: 'Choose what the article reports about {player} from the list.',
  classifyAttachment:
    'Attach the article to an event of the type {type} for {player}, or create a new one',
  classifyJoin: '{description} (dated {reference}, {status})',
  classifyJoinAttached:
    '{description} (dated {reference}, {status}, already attached to this article)',
  classifyNewEvent: 'Create a new event',
  classifyNoneToJoin:
    'No detected event of the type {type} for {player} can be joined: a new event is created.',
  classifyNoneToJoinIfDistinct:
    'No detected event of the type {type} for {player} can be joined: a new event is created only if you state that the fact is distinct.',
  classifyAttachmentMissing: 'Choose the event that the article joins, or a new event.',
  classifyAttachmentMissingFor:
    'Choose the event of {player} that the article joins, or a new event.',
  classifyHistorical: 'A distinct fact for {player}, or give it up',
  classifyOnlyForNewEvent: 'Answer only if you create a new event.',
  classifySameFact:
    'A historical event already reports this fact, dated {reference}: {description}',
  classifyDistinct: 'The fact is distinct',
  classifyGiveUp: 'Give up this fact',
  classifyHistoricalMissing: 'State that the fact is distinct, or give it up.',
  classifyHistoricalMissingFor: 'State that the fact about {player} is distinct, or give it up.',
  classifyPossibleDuplicate: 'If a new event is created, it carries the mark: {mark}.',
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
  journalPageWithoutRun: 'This page has no run',
  journalPageWithoutRunReason: 'The list of runs ends before this page.',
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
  noLastDayChosen: 'No last day chosen',
  indicatorsNeedLastDay:
    'Choose the last day of the period as well to see the quality indicators of the detection.',
  noFirstDayChosen: 'No first day chosen',
  indicatorsNeedFirstDay:
    'Choose the first day of the period as well to see the quality indicators of the detection.',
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
  // The detected-events block of the player page (JOU-03, JOU-26, DET-57, DET-43, DET-46,
  // DET-25, DET-32, DET-33, CL-JOU-19, CL-DET-14, CL-DET-15, IHM-56): the label of the
  // exposure indicator with its count and its window, a line's labels and the position of a
  // dismissal, the empty state, and the link to the detected events of the player
  playerExposure: 'Exposure',
  playerExposureCount:
    '{count} {count|article|articles} citing this player, over the last {days} {days|day|days}',
  playerDetectedReason: 'Dismissal reason',
  playerDetectedMarks: 'Marks',
  playerDismissedBeforeTipOff: '{reason}, before tip-off',
  playerDismissedAfterTipOff: '{reason}, after tip-off',
  playerDetectedNone: 'No detected event yet',
  playerDetectedNoneReason:
    'The daily detection has found no event for this player in the press: the events it finds, dismissed ones included, appear here.',
  playerDetectedShowAll: 'Show every detected event of this player',

  // The fate of an article: its references, recognized players, results and attached events
  // (DET-54, DET-53, DET-47, CL-DET-07, IHM-71).
  articleReferences: 'References',
  articleFirstCollected: 'First collected',
  articleFate: 'Fate',
  articleStatus: 'Status',
  articleAttachedEvents: 'Attached events',
  articleNoAttachedEvent: 'No event is attached to this article.',
  articleOpenEvent: 'Open event {id}',
  articleNotRelevantReasons: 'Reasons it is not relevant',
  articleRecognizedPlayers: 'Recognized players',
  articleNoRecognizedPlayer: 'No recognized player',
  articleNoRecognizedPlayerReason:
    'The daily detection has not read this article yet. Its players appear here once it has.',
  articleNoRecognizedPlayerPrefilter: 'The prefilter found no followed player in this article.',
  articlePartReason: 'Not relevant: {reason}',
  articleResults: 'Classification results',
  articleNoResult: 'No classification result',
  articleNoResultReason:
    'The classification has not run on this article yet. Its results appear here once it has.',
  articleNoResultWaiting:
    'The classification is waiting for this article. Its results appear here once it has run.',
  articleNoResultNoPlayer:
    'The prefilter found no followed player in this article, so the classification never ran on it.',
  articleNoResultClosed:
    'Every part of this article was closed before the classification ran on it, for the reason written with its player.',
  articleNoResultStored: 'No classification result is stored for this article.',
  articleResultTitle: 'Result {n}: {player}',
  articleClassifiedAt: 'Classified at',
  articleModel: 'Provider and model',
  articlePlayerCorrection: 'Player correction',
  articlePlayerCorrectedOn: 'You corrected the player on {instant}.',
  articleFacts: 'Facts',
  articleNoFact: 'This result holds no fact.',
  articleEventType: 'Event type',
  articleJustification: 'Justification',
  articleOutcome: 'Outcome',
  articleReason: 'Reason',
  articleAttachedEvent: 'Attached event',
  // An area adds its groups above this line, one commented group per screen or task.
} as const;
