// The public API of the event types (module map, section 2.4): the types of types.ts,
// then one slot per other file that the plan gives the module, with the operations
// it will export. A task adds its exports in its own file's slot only (section 9).

// types.ts
export type {
  EventTypeRow,
  EventTypeStatusChangeRow,
  NewEventTypeRow,
  NewEventTypeStatusChangeRow,
  NewTypeIllustrationSourceRow,
  NewTypeOccurrenceRow,
  NewTypeSheetChangeRow,
  NewTypeSheetVersionRow,
  TypeIllustrationSourceRow,
  TypeOccurrenceRow,
  TypeSheetChangeRow,
  TypeSheetVersionRow,
} from './types';

// seed.ts
export { seedCandidateTypes } from './seed';

// proposals.ts
export { coverageThresholdBounds, createProposal, editProposal } from './proposals';
export type {
  CoverageThreshold,
  CoverageThresholdBounds,
  DocumentationDifficulty,
  InvalidProposalFields,
  ProposalEdit,
  ProposalEditRefusal,
  ProposalFieldErrors,
  ProposalOrigin,
  ProposalSheet,
  SwitchedOffCriterion,
} from './proposals';

// validate.ts
export {
  checklistFor,
  missingSheetElements,
  recordProposedSupplements,
  validate,
} from './validate';
export type {
  ChecklistPoint,
  SheetElement,
  Validated,
  Validation,
  ValidationChecklist,
  ValidationRefusal,
} from './validate';

// modify.ts: modify, defaultQualification
export { defaultQualification, modify } from './modify';
export type {
  ModificationFieldErrors,
  ModificationKind,
  ModificationRefusal,
  Modified,
  ModifiedSheet,
  Qualification,
  SheetChange,
  SheetModification,
  SubstantiveChangeScope,
} from './modify';

// criterion-switch.ts
export { setSwitchedOffCriterion } from './criterion-switch';
export type {
  CriterionSwitch,
  CriterionSwitched,
  CriterionSwitchRefusal,
} from './criterion-switch';

// merge.ts: merge
export { merge } from './merge';
export type { MergeCoverage, Merged, MergedType, MergeRefusal, TypeMerge } from './merge';

// split.ts: split
export { split } from './split';
export type { Split, SplitMade, SplitRefusal, SplitSheet, SplitSheetRefusal } from './split';

// review-events.ts (eventsToReview sits in type-detail.ts)
export { distributeEvent, requalifyEvent } from './review-events';
export type {
  Distribution,
  DistributionChoice,
  EventSettled,
  EventToErase,
  Requalification,
  RequalificationChoice,
  ReviewOutcome,
  ReviewRefusal,
} from './review-events';

// lifecycle.ts (reject, reopen) and withdrawal.ts (withdrawType, reactivate)
export { reject, reopen } from './lifecycle';
export type { Rejection, RejectionRefusal, Reopening, ReopeningRefusal } from './lifecycle';
export { reactivate, withdrawType } from './withdrawal';
export type {
  ReactivationRefusal,
  ReasonProblem,
  Withdrawal,
  WithdrawalRefusal,
} from './withdrawal';

// exploration.ts, with exploration-creation.ts beside it for the size limits
export { generateExplorationPrompt, previewExplorationResponse } from './exploration';
export type {
  ExplorationAim,
  ExplorationDuplicate,
  ExplorationPreview,
  ExplorationPromptChoice,
  ExplorationPromptRefusal,
  PreviewedType,
} from './exploration';
export { createFromExploration } from './exploration-creation';
export type {
  CopiedElement,
  DiscardExplorationDraft,
  ElementPick,
  ExplorationChoice,
  ExplorationCreation,
  ExplorationCreationRefusal,
  ExplorationTargetPicks,
} from './exploration-creation';

// detection-proposals.ts (Lot 2)
export {
  addOccurrence,
  detachOccurrence,
  eraseOccurrencesOf,
  proposalArticleReferences,
  receiveDetectionProposal,
} from './detection-proposals';
export type {
  ArticleReference,
  DetachRefusal,
  DetectedFact,
  DetectionProposal,
  EntryRefusal,
  ReceivedFact,
} from './detection-proposals';

// attach.ts (Lot 2)
export { attachAsOccurrence } from './attach';
export type { AttachRefusal, ProposalAttachment } from './attach';

// occurrences.ts (Lot 2)
export { occurrencesOf } from './occurrences';
export type { TypeOccurrence } from './occurrences';

// queries.ts, with type-detail.ts and duplicates.ts beside it for the size limits
export {
  doNotReproposeList,
  handledByCalendarList,
  listByStatus,
  resolveTypeId,
  resolveTypeIds,
  sheetContent,
  validatedSheets,
} from './queries';
export type {
  CalendarDerivation,
  EventTypeOrigin,
  EventTypeStatus,
  ExplorationEntry,
  ListedType,
  NamedType,
  SheetContent,
  SheetPurpose,
  StatusGroup,
  TypeRef,
  TypeRejectionReason,
  TypeResolution,
  TypeWithdrawalReasonKind,
  ValidatedSheet,
} from './queries';
export {
  broadeningVersions,
  eventsToReview,
  getType,
  sheetHistory,
  versionCounters,
} from './type-detail';
export type {
  EventToReview,
  IllustrationSource,
  SheetChangeContent,
  SheetHistoryEntry,
  StatusTransition,
  TypeDetail,
  TypeLinkMark,
  VersionCounters,
} from './type-detail';
export { duplicateCloseness, possibleDuplicates } from './duplicates';
export type { Closeness, DuplicateCandidate, PossibleDuplicate } from './duplicates';

// check-facts.ts: checkFacts, the taxonomy as the checks of a research result read it
export { checkFacts } from './check-facts';
