// The public API of the display code that several routes share (module map, section 2.6):
// values in, props or elements of `@/lib/ui` out, every text from `@/lib/wording`; no
// database, no Server Action, no state, no fetch. One sub-folder per domain module whose
// values the parts read, which they import as types only, since client components import
// this barrel. Each task adds its group of exports here, one commented group per part.

// --- alerts: the line of an alert sheet (IHM-22, IHM-33) ---
export { AlertLine } from './alerts/alert-line';

// --- backtests: the deadline of a request to do and its time remaining ---
export { requestDeadlineShortText, requestDeadlineText } from './backtests/request-deadline';
export type { RequestDeadlineText, ShownDeadline } from './backtests/request-deadline';

// --- backtests: the line of a detected event attached to a request (BKT-18) ---
export { attachedEventText } from './backtests/attached-event';
export type { AttachedEventText } from './backtests/attached-event';

// --- backtests: the supplementary requests proposed for one type ---
export { allSupplementsRefusal, SupplementAcceptAll } from './backtests/supplement-accept-all';
export type { SupplementAcceptAllProps } from './backtests/supplement-accept-all';
export { SupplementProposals } from './backtests/supplement-proposals';
export type {
  SupplementLineOffer,
  SupplementProposalLine,
  SupplementProposalsProps,
} from './backtests/supplement-proposals';

// --- detection: the fields of an owner's classification of an article (DET-28, DET-58) ---
export {
  ClassificationProposalFields,
  ClassificationTypeField,
} from './detection/classification-fields';
export type {
  AttachableEvent,
  ClassificationDefaults,
  ClassificationProposal,
  ClassificationProposalFieldsProps,
  ClassificationTypeFieldProps,
  SameFact,
} from './detection/classification-fields';
export {
  classificationChoiceOf,
  classificationField,
  classificationProposalOf,
} from './detection/classification-form-data';
export type {
  ClassificationAnswer,
  ClassificationChoice,
  ClassificationOffer,
  ClassificationPart,
  ClassificationQuestions,
  HistoricalAnswer,
} from './detection/classification-form-data';

// --- games: the line of a mapping candidate (JOU-10, IHM-66) ---
export { candidateLine } from './games/candidate-line';

// --- players: the fields of the name variants and the names shared with other players (JOU-08, JOU-09) ---
export { SharedNames } from './players/shared-names';
export type { PlayerPage, SharedName } from './players/shared-names';
export { VariantFields } from './players/variant-fields';
export { NEW_VARIANT, variantErrors, variantField, variantsOf } from './players/variant-form-data';
export type { VariantRow } from './players/variant-form-data';

// --- incidents: the name of an incident ---
export { incidentName } from './incidents/incident-name';

// --- sensitivity: the verdicts chance alone would produce and the last parameter change ---
export { ChanceVerdicts } from './sensitivity/chance-verdicts';
export { ParameterChange } from './sensitivity/parameter-change';

// --- taxonomy: the fields of a type sheet and the clean-and-datable checklist ---
export { ChecklistFields } from './taxonomy/checklist-fields';
export type { ChecklistFieldsProps } from './taxonomy/checklist-fields';
export { invalidSheetErrors, sheetRefusalErrors } from './taxonomy/sheet-errors';
export type { SheetFieldErrors, SheetRefusal } from './taxonomy/sheet-errors';
export { SheetFields } from './taxonomy/sheet-fields';
export type { SheetFieldsProps } from './taxonomy/sheet-fields';
export {
  checklistFieldName,
  parseConfirmedPoints,
  parseModifiedSheet,
  parseProposalSheet,
  parseSwitchedOffCriterion,
  sheetFieldNames,
  sheetPrefix,
} from './taxonomy/sheet-form-data';
export type {
  SheetDefaults,
  SheetField,
  SheetFieldNames,
  SheetParseRefusal,
} from './taxonomy/sheet-form-data';
export {
  checklistPointSentence,
  documentationDifficultyOptions,
  sheetFieldLabel,
  switchedOffCriterionOptions,
} from './taxonomy/sheet-labels';

// --- taxonomy: the sheet version of an event's qualification ---
export { sheetVersionLabel } from './taxonomy/sheet-version';

// --- sensitivity: the case list and the verdict history of a profile or a trend, the
// filter by origin of the case list, and the tracker of first labels that both share ---
export { caseListProps } from './sensitivity/case-list-props';
export { firstLabels } from './sensitivity/first-labels';
export { caseOriginOf } from './sensitivity/origin-filter';
export type { AddressParams } from './sensitivity/origin-filter';
export { verdictHistoryProps } from './sensitivity/verdict-history-props';

// --- sensitivity: the tally of a profile or a trend, and why a type has no trend ---
export { noTrendState } from './sensitivity/no-trend-state';
export { ProfileTally } from './sensitivity/profile-tally';

// --- withdrawal: what became of the Telegram messages after an erasure (TEL-38) ---
export { TelegramOutcome } from './withdrawal/telegram-messages';
