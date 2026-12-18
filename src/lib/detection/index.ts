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

// prefilter.ts: prefilterNew, reprefilterForPlayer, reprefilterForVariant; its name matcher
// sits in name-matcher.ts and its read of the searched names in prefilter-search.ts, both
// internal to the module
export { prefilterNew, reprefilterForPlayer, reprefilterForVariant } from './prefilter';
export type { PrefilterCounters, Reprefiltered } from './prefilter';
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
// grouping.ts: the grouping of the facts into events (no operation of its own exposed)
// routing.ts: the routing of each new event (no operation of its own exposed)
// proposals.ts: requeueProposalArticles, releaseRejectedProposalArticles, moveProposalFacts
export {
  moveProposalFacts,
  releaseRejectedProposalArticles,
  requeueProposalArticles,
} from './proposals';
// owner-actions.ts: classifyManually, requestReclassification, rescue, markNotSameFact, moveReferenceDateEarlier, liftDatingToVerify
// dismissal.ts: dismiss, reinstate
// corrections.ts: correct
// runs.ts: purgeExpiredRuns, addRunCounters
// queries.ts: notRelevant, runs, qualityIndicators, dismissalRateByBand, articleFate, instructions, detectedEvents, detectedEventDetail, previewDismissal, previewOwnerClassification
// instructions sits in queries.ts, detectedEvents and detectedEventDetail in
// detected-events.ts, articleFate and notRelevant in article-fate.ts, split for their size
export { instructions } from './queries';
export type { DetectionListPage, ModelInstructions } from './queries';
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
// erase.ts: eraseEventData, erasePlayerData, previewErasure
// merge.ts is internal to the module (the merge of two detected events, DET-47): nothing of it is exported here.
