// The public API of the statistics core: the shared types, then one slot per part of
// the module map (section 2.2), in its order, and in each part's slot one sub-slot per
// file that the plan gives the part. A task adds its exports under its own file's
// sub-slot only; a file that the plan did not foresee gets its sub-slot at the end of
// its part's slot (module map, section 9).

// --- Shared types ----------------------------------------------------------------
export type {
  BacktestRequestId,
  BaselinePhase,
  CaseId,
  EngineParams,
  EpochMs,
  EventOrigin,
  EventTypeId,
  GameId,
  GamePhase,
  GameStatus,
  IsoDate,
  LinesGame,
  PlayerEventId,
  PlayerId,
  ScheduleGame,
  SeriesId,
  TeamId,
} from './types';

// --- performance/ ----------------------------------------------------------------

// performance/game-score.ts
export { gameScore } from './performance/game-score';
export type { GameScoreInput } from './performance/game-score';

// performance/box-score.ts
export { verifyBoxScore } from './performance/box-score';
export type { BoxScoreCheck } from './performance/box-score';
export type { BoxScoreLine } from './performance/box-score';
export type { CheckedBoxScore } from './performance/box-score';
export type { FailedCheck } from './performance/box-score';
export type { MissingElement } from './performance/box-score';

// performance/performance-index.ts
export { performanceIndex } from './performance/performance-index';

// performance/participation.ts
export { participationOf } from './performance/participation';
export type { Participation } from './performance/participation';

// performance/playing-time.ts
export { classifyGame } from './performance/playing-time';
export { playingTimeThreshold } from './performance/playing-time';
export type { GamePlayClassification } from './performance/playing-time';
export type { PlayerGame } from './performance/playing-time';

// --- baseline/ -------------------------------------------------------------------

// baseline/season-baseline.ts
export { baselinePhaseOf } from './baseline/season-baseline';
export { seasonBaseline } from './baseline/season-baseline';
export type { BaselineGame } from './baseline/season-baseline';
export type { SeasonBaseline } from './baseline/season-baseline';
export type { SeasonBaselineInput } from './baseline/season-baseline';
export type { SeasonBaselineStatus } from './baseline/season-baseline';

// baseline/indicative-comparison.ts
export { indicativeComparison } from './baseline/indicative-comparison';
export type { IndicativeComparison } from './baseline/indicative-comparison';
export type { IndicativeComparisonInput } from './baseline/indicative-comparison';
export type { IndicativeSeason } from './baseline/indicative-comparison';

// --- schedule/ -------------------------------------------------------------------

// schedule/team-record.ts
export { teamRecord } from './schedule/team-record';
export type { TeamWinLossRecord } from './schedule/team-record';

// schedule/series.ts
export { rebuildSeries } from './schedule/series';
export type { RebuiltSeries, SeriesGame, SeriesGamePosition, SeriesRound } from './schedule/series';

// schedule/phase-state.ts
export { phaseState } from './schedule/phase-state';
export type {
  PhaseGame,
  PhaseOf,
  PhaseSeries,
  PhaseState,
  SeasonSchedule,
} from './schedule/phase-state';

// schedule/seasons.ts
export { seasonOfDate } from './schedule/seasons';
export { seasonSpan } from './schedule/seasons';
export type { SeasonNotRead } from './schedule/seasons';
export type { SeasonOfDateResult } from './schedule/seasons';
export type { SeasonSpan } from './schedule/seasons';
export type { SeasonSpanInput } from './schedule/seasons';

// schedule/team-membership.ts
export { teamGames } from './schedule/team-membership';
export { teamMembership } from './schedule/team-membership';
export type { PlayerLine } from './schedule/team-membership';
export type { PlayerTeamChange } from './schedule/team-membership';
export type { TeamGame } from './schedule/team-membership';
export type { TeamStint } from './schedule/team-membership';

// schedule/next-game.ts
export { expectedGameOf } from './schedule/next-game';
export { nextGameOf } from './schedule/next-game';
export type { ExpectedGame } from './schedule/next-game';
export type { GameVenue } from './schedule/next-game';
export type { NextGame } from './schedule/next-game';
export type { NextGameCandidate } from './schedule/next-game';
export type { NextGameSchedule } from './schedule/next-game';

// schedule/player-indicators.ts
export { firstNbaGameOf } from './schedule/player-indicators';
export { indicatorsOf } from './schedule/player-indicators';
export type { CareerSeasons } from './schedule/player-indicators';
export type { FirstNbaGame } from './schedule/player-indicators';
export type { FirstNbaGameResult } from './schedule/player-indicators';
export type { IndicatorLine } from './schedule/player-indicators';
export type { IndicatorsResult } from './schedule/player-indicators';
export type { PlayerIndicators } from './schedule/player-indicators';

// --- measured-game/ --------------------------------------------------------------

// measured-game/attachment.ts
export { attachToMeasuredGame } from './measured-game/attachment';
export type { Attachment } from './measured-game/attachment';
export type { AttachmentContext } from './measured-game/attachment';
export type { AttachmentEvent } from './measured-game/attachment';
export type { AttachmentGame } from './measured-game/attachment';
export type { ReferenceInstantOrigin } from './measured-game/attachment';

// measured-game/precedence.ts
export { classifyPrecedence } from './measured-game/precedence';
export type { Precedence } from './measured-game/precedence';
export type { PrecedenceGame } from './measured-game/precedence';
export type { PrecedenceSource } from './measured-game/precedence';

// measured-game/late-detection.ts
export { isDetectedAfterTipOff } from './measured-game/late-detection';
export type { LateDetectionInput } from './measured-game/late-detection';

// --- cases/ ----------------------------------------------------------------------

// cases/case-state.ts
export { caseState } from './cases/case-state';
export type { CaseSeasons } from './cases/case-state';
export type { CaseState } from './cases/case-state';
export type { CaseStateEvent } from './cases/case-state';
export type { CaseStateInput } from './cases/case-state';
export type { CaseStatus } from './cases/case-state';
export type { CaseStatusReason } from './cases/case-state';
export type { MeasuredGameStatistics } from './cases/case-state';

// cases/normalized-gap.ts
export { normalizedGap } from './cases/normalized-gap';
export type { GapBaseline } from './cases/normalized-gap';
export type { GapStatus } from './cases/normalized-gap';
export type { NormalizedGap } from './cases/normalized-gap';

// cases/doubtful-criteria.ts
export { doubtfulCaseCriteria } from './cases/doubtful-criteria';
export type { ContextIndications } from './cases/doubtful-criteria';
export type { DoubtfulCaseCriteria } from './cases/doubtful-criteria';
export type { DoubtfulCaseCriteriaInput } from './cases/doubtful-criteria';
export type { TriggeredCriterion } from './cases/doubtful-criteria';

// cases/grouping.ts
export { groupCases } from './cases/grouping';
export type { CaseEvent } from './cases/grouping';
export type { CaseGroup } from './cases/grouping';

// cases/review-flags.ts
export { caseReviewFlags } from './cases/review-flags';
export type { ReviewFlag } from './cases/review-flags';
export type { ReviewFlagInput } from './cases/review-flags';

// cases/manual-decisions.ts
export { applyManualDecisions } from './cases/manual-decisions';
export { effectiveDecision } from './cases/manual-decisions';
export type { DecidableCase } from './cases/manual-decisions';
export type { DecidedCase } from './cases/manual-decisions';
export type { ManualDecision } from './cases/manual-decisions';

// cases/game-criteria.ts
export type { GameCriteriaParams } from './cases/game-criteria';

// --- profiles/ -------------------------------------------------------------------

// profiles/tally.ts
export { tallyProfile } from './profiles/tally';
export type { ProfileCase, ProfileTally, TallyExitReason } from './profiles/tally';

// profiles/verdict.ts
export {
  compareCasesInFixedOrder,
  profileVerdict,
  signalVerdict,
  verdictQuantities,
} from './profiles/verdict';
export type {
  ProfileVerdict,
  Verdict,
  VerdictDirection,
  VerdictLevel,
  VerdictQuantities,
} from './profiles/verdict';

// profiles/confidence.ts
export { doubtfulShare, profileConfidence } from './profiles/confidence';
export type {
  ConfidenceInputs,
  ConfidenceStepDownReason,
  ConfidenceValues,
  ProfileConfidence,
} from './profiles/confidence';

// profiles/robustness.ts
export { runRobustnessTest } from './profiles/robustness';
export type { RobustnessTest, RobustnessTrial } from './profiles/robustness';

// profiles/checks.ts
export { profileChecks } from './profiles/checks';
export type { ManuallyDecidedCase, ProfileChecks } from './profiles/checks';

// profiles/general-trend.ts
export { generalTrend, topContributorShare } from './profiles/general-trend';
export type { GeneralTrendInput, GeneralTrendValues, TrendCase } from './profiles/general-trend';

// profiles/expected-false-signals.ts
export { expectedFalseSignals } from './profiles/expected-false-signals';
export type { ExpectedFalseSignals } from './profiles/expected-false-signals';

// profiles/verdict-history.ts
export { statisticsUpdateCause, verdictChanges } from './profiles/verdict-history';
export type {
  StatisticsUpdateCause,
  StatisticsUpdateEffects,
  VerdictAndConfidence,
  VerdictChange,
} from './profiles/verdict-history';

// profiles/evaluate-player.ts
export { evaluatePlayer } from './profiles/evaluate-player';
export type { PlayerEvaluation, PlayerProfile } from './profiles/evaluate-player';

// profiles/profile-view.ts
export type { ProfileViewValues } from './profiles/profile-view';

// profiles/evaluate-trend.ts
export { evaluateTrend } from './profiles/evaluate-trend';
export type { CaseOrigin } from './profiles/evaluate-trend';
export type { EvaluatedTrend } from './profiles/evaluate-trend';
export type { ProfileView } from './profiles/evaluate-trend';
export type { TrendEvaluationInput } from './profiles/evaluate-trend';
export type { TypeStatus } from './profiles/evaluate-trend';

// profiles/evaluate-cases.ts
export type { CaseCriterion, CaseKey, DecidedValues } from './profiles/evaluate-cases';
export type { EvaluatedCase, EvaluationEvent, EvaluationType } from './profiles/evaluate-cases';
export type { ManualCriterion, PlayerEvaluationInput, StoredCase } from './profiles/evaluate-cases';

// profiles/evaluate-game.ts
export type { BaselineUsed } from './profiles/evaluate-game';
export type { EvaluationGame } from './profiles/evaluate-game';
export type { EvaluationTeamGame } from './profiles/evaluate-game';
export type { MeasuredValues } from './profiles/evaluate-game';

// profiles/case-counting.ts
export type { DismissedCase, EvaluationStateEvent } from './profiles/case-counting';

// --- tracking/ -------------------------------------------------------------------

// tracking/forecast.ts
export { forecastAt } from './tracking/forecast';
export { forecastVersions } from './tracking/forecast';
export { frozenForecast } from './tracking/forecast';
export { isAwaitingLateForecast } from './tracking/forecast';
export type { Forecast } from './tracking/forecast';
export type { ForecastFreeze } from './tracking/forecast';
export type { ForecastHistory } from './tracking/forecast';
export type { ForecastSource } from './tracking/forecast';
export type { ForecastVersion } from './tracking/forecast';
export type { PairValueVersion } from './tracking/forecast';
export type { TrendValueVersion } from './tracking/forecast';

// tracking/recording.ts
export { recordingTiming } from './tracking/recording';
export type { RecordingTiming } from './tracking/recording';
export type { RecordingTimingInput } from './tracking/recording';

// tracking/category.ts
export { caseCategory } from './tracking/category';
export { chanceExpectedCounts } from './tracking/category';
export { gapInForecastDirection } from './tracking/category';
export type { CaseCategory } from './tracking/category';
export type { ChanceExpectedCounts } from './tracking/category';

// tracking/assessment.ts
export { assessCases } from './tracking/assessment';
export { gapSummary } from './tracking/assessment';
export type { AssessedCase } from './tracking/assessment';
export type { CaseSetAssessment } from './tracking/assessment';
export type { GapSummary } from './tracking/assessment';
export type { RowAssessment } from './tracking/assessment';
export type { TooFewTrackedCases } from './tracking/assessment';

// tracking/decisions.ts
export { decisionStanding, isPostTipOff, isPostTipOffDecision } from './tracking/decisions';
export type { DecisionStanding, DecisionStandingInput, TipOffGames } from './tracking/decisions';
export type { PostTipOffDecisionEffect, TrackedCaseDecision } from './tracking/decisions';

// tracking/case-place.ts
export { overallSubrowOf } from './tracking/case-place';
export type { OverallSubrowKind, TableForecast } from './tracking/case-place';
export type { TableTrackedCase, TrackedCaseOutcome } from './tracking/case-place';

// tracking/table-rows.ts
export type { PlayerStatus, TableEventType, TablePlayer } from './tracking/table-rows';
export type { ValidationRowPlace, ValidationRowScope } from './tracking/table-rows';

// tracking/row-values.ts
export type { CaseSetValues, CategoryCounts } from './tracking/row-values';
export type { SeparateCounts, TouchedCount } from './tracking/row-values';

// tracking/historical-mean-gap.ts
export type { TableHistoricalCase } from './tracking/historical-mean-gap';

// tracking/validation-table.ts
export { validationRows } from './tracking/validation-table';
export type { RegroupingExit } from './tracking/validation-table';
export type { ValidationRow, ValidationTableInput } from './tracking/validation-table';

// --- alerts/ ---------------------------------------------------------------------

// alerts/grouping.ts
export { placeEvent, relatedSheets } from './alerts/grouping';
export type { GroupingSheet, SheetEvent, SheetPlacement } from './alerts/grouping';

// alerts/state.ts
export { isLateSheet, sheetState } from './alerts/state';
export type {
  AlertSheetCancellationReason,
  AlertSheetState,
  CancelingChange,
  SheetStateEvent,
  SheetStateInput,
  SheetTiming,
} from './alerts/state';

// alerts/caveats.ts
export { sheetCaveats } from './alerts/caveats';
export type {
  Caveat,
  CaveatEvent,
  CaveatKind,
  CaveatSection,
  DirectionCaveatForm,
  KnownContextReason,
  SheetCaveatsInput,
} from './alerts/caveats';

// alerts/caveat-thresholds.ts
export type { CaveatProfile, CaveatThresholds, CaveatTrend } from './alerts/caveat-thresholds';

// alerts/expected-game-context.ts
export { expectedGameContext } from './alerts/expected-game-context';
export type { ExpectedGameFacts } from './alerts/expected-game-context';

// --- backtest/ -------------------------------------------------------------------

// backtest/counting.ts
export { countingPeriods, firstUncoveredOn } from './backtest/counting';
export type { CoveredPeriod, TypeCoverage } from './backtest/counting';

// backtest/extents.ts
export { initialExtent, reduceExtent, supplementExtent, updateExtent } from './backtest/extents';
export type {
  BacktestRequestKind,
  CoveredResearchType,
  ExtentResult,
  PlannedType,
  PlanResult,
  Reduction,
  RequestedType,
  RequestUpdate,
  ResearchType,
} from './backtest/extents';

// backtest/retained-coverage.ts
export { isTypeCovered, retainedCoverage } from './backtest/retained-coverage';
export type {
  CoverageGap,
  CoverageWarning,
  DeclaredCoverage,
  RetainedCoverage,
  RetainedPeriod,
} from './backtest/retained-coverage';

// backtest/proposals.ts
export { incompleteImportSupplement, isTypeSupplementNeeded } from './backtest/proposals';

// backtest/deadline.ts
export { deadlineOf, rankTodo } from './backtest/deadline';
export type {
  Deadline,
  DeadlineGame,
  NoGameScheduled,
  NoNextGameReason,
  RequestToDo,
} from './backtest/deadline';

// backtest/urgency.ts
export {
  measuredGameTiming,
  movedDeadline,
  orderAttachedEvents,
  urgentEvent,
} from './backtest/urgency';
export type {
  AttachedEventGame,
  MeasuredGameTiming,
  UrgencyGame,
  UrgentEvent,
} from './backtest/urgency';

// --- correspondence/ -------------------------------------------------------------

// correspondence/links.ts
export { cleanLink, isSameLink } from './correspondence/links';

// correspondence/match.ts
export { classify, duplicatesInResult } from './correspondence/match';
export type { ComparedEvent, DuplicateKind, ReferenceDate } from './correspondence/match';

// --- calendar/ -------------------------------------------------------------------

// calendar/calendar-games.ts
export { birthdayGames } from './calendar/calendar-games';
export { formerTeamGames } from './calendar/calendar-games';
export { gamesToDerive } from './calendar/calendar-games';
export type { Birthday } from './calendar/calendar-games';
export type { CalendarGame } from './calendar/calendar-games';
export type { CalendarGamesResult } from './calendar/calendar-games';
export type { CalendarPlayer } from './calendar/calendar-games';
export type { CalendarSchedule } from './calendar/calendar-games';
export type { DerivationRun } from './calendar/calendar-games';
export type { DerivedGame } from './calendar/calendar-games';
export type { FormerTeamGame } from './calendar/calendar-games';
