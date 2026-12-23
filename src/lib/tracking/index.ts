// The public API of the tracked cases and the validation table (module map, section 2.5): the
// types of types.ts, then one slot per other file that the plan gives the module, with the
// operations it will export. A task adds its exports in its own file's slot only (section 9).

// types.ts
export type {
  CaseCategoryChangeRow,
  ForecastVersionRow,
  NewCaseCategoryChangeRow,
  NewForecastVersionRow,
  NewRegroupingExitRow,
  NewTrackedCaseDecisionRow,
  NewTrackedCaseRow,
  NewTrackedGameResultRow,
  RegroupingExitRow,
  TrackedCaseDecisionRow,
  TrackedCaseRow,
  TrackedGameResultRow,
} from './types';

// create.ts
export { createTrackedCase, ensureTrackedCases } from './create';
export type { ExpectedGameStart, TrackedCaseCreated, TrackedCaseRefusal } from './create';
export { recordDecision } from './decisions';
export type { DecisionInput, DecisionRecordRefusal, PostTipOffDecisionKind } from './decisions';
// forecasts.ts: refreshForecasts, nextDueAt
export { refreshForecasts } from './forecasts';
export type { ForecastRefresh } from './forecasts';
export { nextDueAt } from './due-instant';
// results.ts
export { runAfterStatsUpdate } from './results';
export type { ResultsProgress, ResultsRun } from './results';
export type { TrackedGameResult } from './result-content';
// validation-table.ts: validationTable
export { validationTable } from './validation-table';
export type { ValidationTable, ValidationTableFilters } from './validation-table';
// references.ts: moveCaseReferences, moveEventReferences
export { moveCaseReferences } from './references';
export { moveEventReferences } from './merge-references';
// queries.ts: trackedCase, trackedCasesOfPlayer, results
export { results, trackedCase, trackedCasesOfPlayer } from './queries';
export type {
  CategoryChange,
  ResultsFilter,
  TrackedCase,
  TrackedDecision,
  TransmittedResult,
} from './queries';
export type { TrackedGame } from './expected-games';
export type { ForecastAtTipOff, FrozenForecast, StoredForecastVersion } from './stored-forecast';
// erase.ts: eraseEventData, erasePlayerData
