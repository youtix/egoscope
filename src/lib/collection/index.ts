// The public API of the news collection (module map, section 2.5): the types of types.ts,
// then one slot per other file that the plan gives the module, with the operations
// it will export. A task adds its exports in its own file's slot only (section 9).

// types.ts
export type {
  ArticleRow,
  ArticleSightingRow,
  CollectionGapRow,
  CollectionSourceReadRow,
  DedupTraceRow,
  NewArticleRow,
  NewArticleSightingRow,
  NewCollectionGapRow,
  NewCollectionSourceReadRow,
  NewDedupTraceRow,
  NewPressSourceDailyCountRow,
  NewPressSourceDeactivationRow,
  NewPressSourceIncidentRow,
  NewPressSourceRow,
  PressSourceDailyCountRow,
  PressSourceDeactivationRow,
  PressSourceIncidentRow,
  PressSourceRow,
} from './types';

// sources.ts, with source-activation.ts, its activation, and source-trial.ts, its trial read
export { addSource, editSource } from './sources';
export type {
  AddRefusal,
  EditRefusal,
  InvalidFields,
  NewSource,
  SourceEdit,
  SourceField,
  SourceWithdrawn,
} from './sources';
export { setSourceActivation, withdrawSource } from './source-activation';
export type { ActivationChange, ActivationRefusal } from './source-activation';
export { previewTrial, sourceRefusalMessage, trialRead } from './source-trial';
export type {
  AlreadyRegistered,
  InvalidTrial,
  PreviewItem,
  Trial,
  TrialItem,
  TrialPreview,
  TrialRead,
  TrialRefusal,
  UnknownZone,
} from './source-trial';
// run.ts, with on-demand.ts, the collection the owner asks for; run-chain.ts and
// run-sources.ts, the rows and the sources of a run, and source-read.ts, read-record.ts,
// read-items.ts and read-gap.ts, the read of one source, are internal
export { runCollection } from './run';
export type { CollectionChunk } from './run';
export { requestOnDemand } from './on-demand';
// dating.ts
export { ownerSourceInstant } from './dating';
export type { OwnerSourceDate, OwnerSourceInstant } from './dating';
// dedup.ts: the deduplication of the articles a run reads (no operation of its own exposed)
// health.ts: the health of the sources, which the run applies (no operation of its own
// exposed); feed-check.ts, its press feeds in the installation check
export { checkFeeds } from './feed-check';
export type { FeedCheck, FeedCheckLine, FeedCheckStatus } from './feed-check';
// purge.ts: the Lot 2 step of the daily purge
export { purgeExpired } from './purge';
export type { CollectionPurge } from './purge';
// queries.ts, with setArticleStatus and countPrefilterKept, and collection-journal.ts
export {
  article,
  articlesOfRun,
  articlesToAnalyze,
  countPrefilterKept,
  setArticleStatus,
  sources,
} from './queries';
export type {
  Article,
  ArticleStatusChange,
  ArticleStatusRefusal,
  ArticleWithSightings,
  NotRelevantReason,
  PrefilterCountRefusal,
  SourceIndicators,
  SourceOverview,
} from './queries';
export { run, runs } from './collection-journal';
export type {
  CatchUpRead,
  CollectionCounters,
  CollectionRun,
  CollectionRunOrigin,
  RunFilter,
  RunIncident,
  SourceRead,
  SourceReadResult,
} from './collection-journal';
// erase.ts
export { eraseArticlesWithoutRole, eraseDetachedArticles } from './erase';
