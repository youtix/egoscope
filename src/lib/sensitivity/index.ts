// The public API of the cases, profiles and trends (module map, section 2.4): the types of types.ts,
// then one slot per other file that the plan gives the module, with the operations
// it will export. A task adds its exports in its own file's slot only (section 9).

// types.ts
export type {
  CaseHistoryEntryRow,
  CaseManualDecisionRow,
  CaseReviewFlagRow,
  CaseRow,
  CaseTriggeredCriterionRow,
  GeneralTrendRow,
  NewCaseHistoryEntryRow,
  NewCaseManualDecisionRow,
  NewCaseReviewFlagRow,
  NewCaseRow,
  NewCaseTriggeredCriterionRow,
  NewGeneralTrendRow,
  NewProfileValueVersionRow,
  NewRecalculationJobRow,
  NewSensitivityProfileRow,
  NewVerdictHistoryEntryRow,
  ProfileValueVersionRow,
  RecalculationJobRow,
  Regrouping,
  RegroupingReactions,
  SensitivityProfileRow,
  VerdictHistoryEntryRow,
} from './types';

// recalculate.ts: requestRecalculation, isRecalculating
export { isRecalculating, requestRecalculation } from './recalculate';
export type {
  FullScope,
  PlayersScope,
  RecalculationCause,
  RecalculationScope,
} from './recalculate';

// full-recalculation.ts: processRecalculationJobs, requestFullRecalculation, nextDueAt,
//   purgeValueVersions; spread, for the size of a file, over full-recalculation.ts,
//   job-units.ts, job-scopes.ts, tracked-case-timing.ts and value-version-purge.ts
export {
  nextDueAt,
  processRecalculationJobs,
  requestFullRecalculation,
} from './full-recalculation';
export type { RecalculationContext, RecalculationProgress } from './full-recalculation';
export type { SourceNotConfigured } from './job-units';
export { purgeValueVersions } from './value-version-purge';
export { isMeasuredGameEstablished } from './tracked-case-timing';

// co-occurrence.ts: coOccurringTypeIds
export { coOccurringTypeIds } from './co-occurrence';

// engine-params.ts: paramsInForce
export { paramsInForce } from './engine-params';

// manual-decisions.ts: excludeCase, reinstateCase, acknowledgeReviewFlag
export { acknowledgeReviewFlag, excludeCase, reinstateCase } from './manual-decisions';
export type {
  CaseDecision,
  DecisionRefusal,
  ManualExclusionReason,
  ManualReinstatementReason,
} from './manual-decisions';

// queries.ts: getProfile, listProfiles, getTrend, listCases, getCase, caseOfEvent, verdictHistory,
//   reviewFlags, isRecalculating, profileValueVersionsUntil, historicalCaseStatusesAt, changedSince
//   spread, for the size of a file, over queries.ts, list-queries.ts, case-queries.ts,
//   case-statuses-at.ts and case-detail.ts, which reads the derived games of derived-game.ts,
//   with the values they share in calculation-values.ts
export { getProfile, getTrend } from './queries';
export type { ProfileDetail, ProfileKey, TrendDetail, TrendSummary } from './queries';
export {
  changedSince,
  listProfiles,
  profileValueVersionsUntil,
  verdictHistory,
} from './list-queries';
export type {
  ChangedItem,
  ChangedSince,
  HistorySubject,
  ProfileFilter,
  ProfileLine,
  ProfileListing,
  ProfileValueVersion,
  Recorded,
  VerdictAndConfidence,
  VerdictChangeEntry,
} from './list-queries';
export { caseOfEvent, listCases, reviewFlags } from './case-queries';
export type {
  CaseEvent,
  CaseGroups,
  CaseLine,
  CaseStatus,
  MeasuredGame,
  ReviewFlagItem,
} from './case-queries';
export { historicalCaseStatusesAt } from './case-statuses-at';
export type { HistoricalCaseStatusAt } from './case-statuses-at';
export { getCase } from './case-detail';
export type {
  CaseCriterion,
  CaseDecisionItem,
  CaseDetail,
  CaseEventDetail,
  CaseEventSource,
  CaseFlag,
  CaseHistoryItem,
} from './case-detail';
export type { DerivationBasis, DerivedGame, GameTeams } from './derived-game';
export type {
  CalculationValues,
  CaseStatusReason,
  CountsBy,
  DoubtfulCaseCriterion,
  ProfileNotice,
  ProfileWarning,
  SwitchableCriterion,
  TallyReasons,
} from './calculation-values';

// erase.ts: eraseEventData, erasePlayerJobs
export { eraseEventData, erasePlayerJobs } from './erase';
export type { ErasureCause } from './erase';

// rebuilt-case.ts: rebuiltCaseOf
export { rebuiltCaseOf } from './rebuilt-case';
export type { RebuiltCase } from './rebuilt-case';

// valid-case-totals.ts, for the list of followed players: withValidCaseTotal
export { withValidCaseTotal } from './valid-case-totals';

// detected-case.ts: createCaseOfDetectedEvent (Lot 2)
export { createCaseOfDetectedEvent } from './detected-case';

// recalculated-cases.ts: recalculatedCasesOf
export { recalculatedCasesOf } from './recalculated-cases';
export type {
  RecalculatedCase,
  RecalculatedCasesQuery,
  RecalculatedCasesRefusal,
} from './recalculated-cases';
