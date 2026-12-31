// The public API of the event detection (module map, section 2.5): the types of types.ts,
// then one slot per other file that the plan gives the module, with the operations
// it will export. A task adds its exports in its own file's slot only (section 9).

// types.ts
export type {
  ArticleAttachmentRow,
  ArticlePartRow,
  ClassificationFactRow,
  ClassificationIncidentDetailRow,
  ClassificationResultRow,
  DetectionRunRow,
  ExposureCountRow,
  NewArticleAttachmentRow,
  NewArticlePartRow,
  NewClassificationFactRow,
  NewClassificationIncidentDetailRow,
  NewClassificationResultRow,
  NewDetectionRunRow,
  NewExposureCountRow,
} from './types';

// prefilter.ts: prefilterNew, reprefilterForPlayer, reprefilterForVariant; the re-prefilter
// sits in reprefilter.ts, split for its size, its name matcher in name-matcher.ts and its
// read of the searched names in prefilter-search.ts, the last two internal to the module
export { prefilterNew } from './prefilter';
export type { PrefilterCounters } from './prefilter';
export { reprefilterForPlayer, reprefilterForVariant } from './reprefilter';
export type { Reprefiltered } from './reprefilter';
// exposure.ts: exposure, purgeExpiredExposure
export { exposure, purgeExpiredExposure } from './exposure';
// queue.ts: processQueue (not built yet), nextDueAt, and queue, moved from queries.ts;
// recordStop, closeIfEmpty, queueSummary and classificationIncidentSummary sit in
// queue-incident.ts and deriveArticleStatus in article-status.ts, split from queue.ts for
// its size
export { nextDueAt, queue } from './queue';
export type {
  ClassificationQueue,
  FailedQueueItem,
  OpenClassificationIncident,
  PlayerGame,
  QueueEntryKind,
  QueueItem,
} from './queue';
export {
  classificationIncidentSummary,
  closeIfEmpty,
  queueSummary,
  recordStop,
} from './queue-incident';
export type { ClassificationIncidentSummary, NearestPlayer, QueueSummary } from './queue-incident';
// classification-chain.ts: classificationChain; wakeQueue stays internal
export { classificationChain } from './classification-chain';
// classify.ts: the classification of one item through the language-model chain (no operation of its own exposed)
// classify-request.ts is internal to the module (what one item of the queue needs before the call), as is classify-inactive.ts, split from it: nothing of them is exported here.
// classify-outcomes.ts is internal to the module (what the answers make of each part, DET-22): nothing of it is exported here.
// classify-store.ts, with classify-facts.ts, split for its size, is internal to the module (the writing of what a classification decided for one item, DET-20 to DET-26): nothing of it is exported here.
// grouping.ts: the grouping of the facts into events (no operation of its own exposed), with
// grouping-plan.ts, grouping-coverage.ts, grouping-checks.ts, grouping-create.ts and
// grouping-reference.ts, split for their size
// routing.ts: the routing of each new event (no operation of its own exposed)
// proposals.ts: requeueProposalArticles, releaseRejectedProposalArticles, moveProposalFacts
export {
  moveProposalFacts,
  releaseRejectedProposalArticles,
  requeueProposalArticles,
} from './proposals';
// owner-actions.ts: classifyManually, requestReclassification, rescue, markNotSameFact, moveReferenceDateEarlier, liftDatingToVerify
// owner-preview.ts: previewOwnerClassification
export { previewOwnerClassification } from './owner-preview';
export type {
  JoinableEvent,
  OwnerClassificationChoice,
  OwnerClassificationPreview,
  OwnerPreviewRefusal,
  SameFactEvent,
} from './owner-preview';
// dismissal.ts: dismiss, reinstate
// corrections.ts: correct
// runs.ts: purgeExpiredRuns, addRunCounters and runs, the detection journal; qualityIndicators sits
// in quality-indicators.ts and dismissalRateByBand in confidence-bands.ts, split from runs.ts for its size
export { addRunCounters, purgeExpiredRuns, runs } from './runs';
export type {
  DetectionCounterDelta,
  DetectionCounters,
  DetectionJournalEntry,
  DetectionJournalFilter,
  DetectionPeriod,
} from './runs';
export { dismissalRateByBand } from './confidence-bands';
export type { BandDismissals, ConfidenceBand } from './confidence-bands';
export { qualityIndicators } from './quality-indicators';
export type { DismissalCount, ModelIndicators } from './quality-indicators';
// queries.ts: notRelevant, articleFate, instructions, detectedEvents, detectedEventDetail, previewDismissal
// instructions sits in queries.ts, detectedEvents and detectedEventDetail in
// detected-events.ts, articleFate and notRelevant in article-fate.ts, split for their size,
// and detectedEventChoices, what the list of the events is filtered by, in
// detected-event-choices.ts
export { instructions } from './queries';
export type { DetectionListPage, ModelInstructions } from './queries';
export { detectedEventChoices } from './detected-event-choices';
export type { DetectedEventChoice, DetectedEventChoices } from './detected-event-choices';
export { detectedEventDetail, detectedEvents } from './detected-events';
export type {
  AttachedArticle,
  DetectedEventDetail,
  DetectedEventLine,
  DetectedEventMarkName,
  DetectedEventsFilter,
  EventDismissal,
} from './detected-events';
export { articleFate, notRelevant } from './article-fate';
export type {
  ArticleFate,
  FateFact,
  FateResult,
  NotRelevantAnswer,
  NotRelevantArticle,
  NotRelevantFilter,
  RecognizedPlayer,
  ResultProvenance,
} from './article-fate';
export type { ReportedEvent } from './reported-events';
// erase.ts: eraseEventData, erasePlayerData, previewErasure
export { eraseEventData } from './erase';
// merge.ts is internal to the module (the merge of two detected events, DET-47): nothing of it is exported here.
