// The public API of the research-result import (module map, section 2.4): the types of types.ts,
// then one slot per other file that the plan gives the module, with the operations
// it will export. A task adds its exports in its own file's slot only (section 9).

// types.ts
export type {
  ImportEventOutcomeRow,
  ImportPossibleDuplicateRow,
  ImportRow,
  NewImportEventOutcomeRow,
  NewImportPossibleDuplicateRow,
  NewImportRow,
} from './types';

// preview.ts: check, with the files preview-content, -scope, -tie, -events, -distribution and
// -sample
export { check } from './preview';
export type { CheckInput, CheckRefusal } from './preview';
export type { CheckDecisions, Confirmation, ImportMode, Preview } from './preview-content';
export type { EventSeason, TypeDistribution } from './preview-distribution';
export type {
  EventAnswer,
  EventToAdd,
  PossibleDuplicate,
  PossibleDuplicateAnswer,
  PreviewEvent,
  PreviewTally,
} from './preview-events';
export type { SampledSource, SourceVerdict, SpotCheck, SpotCheckVerdict } from './preview-sample';
export type { AttachmentOffer, TieOffer } from './preview-tie';

// detected-duplicates.ts: detectedSources
export { detectedSources } from './detected-duplicates';
export type { DetectedSource } from './detected-duplicates';

// save.ts: save
export { save } from './save';
export type { SaveAnswer } from './save';
export type { SaveInput } from './save-judgment';
export type { SaveConfirmations, SaveRefusal } from './save-refusals';

// correction-message.ts: correctionMessage
export { correctionMessage } from './correction-message';

// historical-edit.ts: correctHistorical, with historical-checks.ts beside it for the size limits
export { correctHistorical } from './historical-edit';
export type { HistoricalCorrectionRefusal } from './historical-edit';
export type {
  CorrectionProblem,
  FailedChecks,
  HistoricalCorrection,
  TypedDate,
  TypedSource,
} from './historical-checks';

// historical-delete.ts: deleteHistorical
export { deleteHistorical } from './historical-delete';

// link-checks.ts: processLinkChecks, nextDueAt
export { nextDueAt, processLinkChecks } from './link-checks';
export type { LinkCheckProgress, LinkCheckRun } from './link-checks';

// queries.ts: history, remainingRefusals, eventTrace
export { eventTrace, history, remainingRefusals, remainingRefusalSum } from './queries';
export type {
  EventTrace,
  ImportHistoryEntry,
  ImportTally,
  RemainingRefusal,
  TracedSource,
} from './queries';

// erase.ts: eraseEventData
export { eraseEventData } from './erase';
