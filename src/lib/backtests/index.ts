// The public API of the backtest requests and coverage (module map, section 2.4): the types of types.ts,
// then one slot per other file that the plan gives the module, with the operations
// it will export. A task adds its exports in its own file's slot only (section 9).

// types.ts
export type {
  BacktestCoveragePeriodRow,
  BacktestRequestEventRow,
  BacktestRequestRow,
  BacktestRequestTypeRow,
  NewBacktestCoveragePeriodRow,
  NewBacktestRequestEventRow,
  NewBacktestRequestRow,
  NewBacktestRequestTypeRow,
} from './types';

// request.ts, with request-write.ts beside it for the size limits: createRequest, OpenRequest
export { createRequest } from './request';
export type { CreateRequestRefusal, ProfiledRequestKind } from './request';
export type { OpenRequest } from './request-write';

// edit.ts: update, reduce, reductionOptions, cancel, cancelRequestToDo
export { cancel, cancelRequestToDo, reduce, reductionOptions, update } from './edit';
export type {
  EditRefusal,
  ReasonRefusal,
  ReductionOption,
  RequestCancel,
  RequestEdit,
  RequestReduction,
  SavedEdit,
} from './edit';

// prompt.ts: recordPromptCopied, hideInProgressBanner, outdatedPrompts
export { hideInProgressBanner, recordPromptCopied } from './prompt';
export type { CopyRefusal, PromptCopyOutcome } from './prompt';

// coverage.ts, with coverage-inheritance.ts and coverage-before.ts beside it for the size limits
export { coverage, isProfiled, recordImport } from './coverage';
export { isTypeCoveredBefore } from './coverage-before';
export type {
  CoverageOrigin,
  CoveragePeriod,
  ImportRecordRefusal,
  SavedImport,
  TypeCoverageEntry,
} from './coverage';
export { inheritCoverage } from './coverage-inheritance';
export type { CoverageInheritance } from './coverage-inheritance';

// coverage-warnings.ts, the coverage warnings of a profile that every screen showing one
// writes (SEN-46): coverageWarning, plannedEnds
export { coverageWarning, plannedEnds } from './coverage-warnings';
export type { CoverageWarningKind } from './coverage-warnings';

// supplements.ts, with supplement-states.ts and supplement-acceptance.ts beside it for the
// size limits: acceptSupplement, proposedSupplements
export { proposedSupplements } from './supplements';
export type {
  ProposalScope,
  SupplementOffer,
  SupplementProposal,
  UncoveredType,
} from './supplements';
export { acceptSupplement } from './supplement-acceptance';
export type {
  AcceptedSupplement,
  SupplementAcceptance,
  SupplementRefusal,
} from './supplement-acceptance';

// detection.ts, with detection-reads.ts beside it for the size limits (Lot 2):
//   routeDetectedEvent, whose two steps createFromDetection and attachDetectedEvent stay
//   internal; the reads rankedTodoRequests (the to-do list in the order of urgency) and
//   attachedEvents (a request's attached events with their expected games and timing)
export { routeDetectedEvent } from './detection';
export type {
  DetectedEventRouting,
  DetectionRouting,
  RoutingCase,
  RoutingRefusal,
} from './detection';
export { attachedEvents, rankedTodoRequests } from './detection-reads';
export type {
  AttachedEvent,
  AttachedEvents,
  AttachedGame,
  RankedTodoRequest,
} from './detection-reads';
// detection-detach.ts: detachFromRequests, an event leaving its former player's requests
export { detachFromRequests } from './detection-detach';

// queries.ts, with request-detail.ts, sheet-versions.ts and request-reads.ts beside it for the
// size limits: list, get, requestsToDo, requestsOfPlayer, inProgress, outdatedPrompts
export { inProgress, list, requestsOfPlayer, requestsToDo } from './queries';
export type { InProgress, PlayerRequest, RequestListPage, RequestListQuery } from './queries';
export { get } from './request-detail';
export type {
  OverallPeriod,
  RequestCancellation,
  RequestDetail,
  RequestType,
} from './request-detail';
export type {
  BacktestRequestKind,
  BacktestRequestOrigin,
  BacktestRequestStatus,
  BacktestRequestTrigger,
  RequestDeadline,
  RequestGame,
  RequestPlayer,
  RequestSummary,
} from './request-reads';
export { outdatedPrompts } from './sheet-versions';
export type { OutdatedPrompt, OutdatedType } from './sheet-versions';
// player-statuses.ts, for the list of followed players: withBacktestStatus
export { withBacktestStatus } from './player-statuses';
export type { PlayerBacktestState } from './player-statuses';
