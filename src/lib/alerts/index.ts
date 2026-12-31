// The public API of the alert sheets (module map, section 2.5): the types of types.ts,
// then one slot per other file that the plan gives the module, with the operations
// it will export. A task adds its exports in its own file's slot only (section 9).

// types.ts
export type {
  AlertSheetCaveatRow,
  AlertSheetEventRow,
  AlertSheetExpectedGameRow,
  AlertSheetOutcomeRow,
  AlertSheetRow,
  AlertSheetSectionRow,
  AlertSheetSnapshotRow,
  AlertSheetUpdateRow,
  NewAlertSheetCaveatRow,
  NewAlertSheetEventRow,
  NewAlertSheetExpectedGameRow,
  NewAlertSheetOutcomeRow,
  NewAlertSheetRow,
  NewAlertSheetSectionRow,
  NewAlertSheetSnapshotRow,
  NewAlertSheetUpdateRow,
} from './types';

// produce.ts: addEvent, with the joining of produce-sheet.ts and the snapshot detail of snapshot-detail.ts
export { addEvent } from './produce';
export type { SheetJoining } from './produce-sheet';
export type { SnapshotDetail } from './snapshot-detail';
// produce-pass.ts: produceForPass
export { produceForPass } from './produce-pass';
// produce-import.ts: produceAfterImport
// complete-values.ts: completeProfileValues
// update-context.ts: addSource, onContextCorrected
export { addSource, onContextCorrected } from './update-context';
// update.ts: onExpectedGameChanged, refreshExpectedGames
// update-status.ts, update-profile-marks.ts: onEventDismissed, onEventReinstated, recordProfileChanges
// membership.ts: onAttachmentCorrected, onCalendarEventDropped
// close.ts: recordOutcomeChange, close
export { close } from './close';
// outcome-changes.ts: recordOutcomeChange, the slot of close.ts split for size
export { recordOutcomeChange } from './outcome-changes';
// queries.ts: list, sheetOfEvent, openSheets, lateSheets
export { lateSheets, list, openSheets, sheetOfEvent } from './queries';
export type {
  AlertHistory,
  AlertSheetFilters,
  AlertSheetLine,
  OutcomeSummary,
  SheetOfEvent,
} from './queries';
// sheet-detail.ts: get, the slot of queries.ts split for size
export { get } from './sheet-detail';
export type { AlertSheetDetail, SheetSection, SheetUpdate } from './sheet-detail';
export type { SheetEventBlock, SheetOutcome } from './sheet-events';
export type { RelatedSheet, SubjectNotice } from './sheet-context';
export type { ExpectedGameEntry, SheetSnapshot } from './sheet-values';
// erase-plan.ts: erasedWith
export { erasedWith } from './erase-plan';
export type { ErasedWith } from './erase-plan';
// erase-plan-rows.ts: lockConcernedSheets
export { lockConcernedSheets } from './erase-plan-rows';
// erase-preview.ts: previewErasure
// erase.ts: eraseEventData, erasePlayerData
