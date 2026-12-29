// The public API of the test support, which only tests, scripts/ and the hermetic
// routes under src/app/api/test/ import (lint): the shared files first, then one slot
// per planning area (module map, section 9.2), where the area exports the factory
// files and the world files that it adds, and nothing else.

// --- Shared files ----------------------------------------------------------------

// timeouts.ts
export { DATABASE_TEST_TIMEOUT_MS } from './timeouts';

// commands.ts
export { readCommand } from './commands';
export type { InvalidCommand } from './commands';

// fixed-clock.ts
export { fixedClock, scriptClock } from './fixed-clock';
export type { ClockCommandError } from './fixed-clock';

// no-query-database.ts
export { noQueryDatabase } from './no-query-database';
export type { NoQueryDatabase } from './no-query-database';

// fake-controls.ts
export { fakeControls, scriptFake } from './fake-controls';

// draft-server.ts
export { draftServerOf, withdrawDrafts } from './draft-server';

// to-do.ts
export { closeTodoItem, openTodoItem } from './to-do';

// scenarios.ts
export {
  applyScenarios,
  playerWithoutBacktest,
  profiledPlayer,
  requestToDo,
  scenarios,
  validatedTypeWithCalendarSibling,
} from './scenarios';
export type { ProfiledPlayer, Scenario, SeedError, World } from './scenarios';

// seed.ts
export { applySeed } from './seed';
export type { InstanceRefusal, Seeded, SeedRequest } from './seed';

// instance-scenario.ts
export { INSTANCE_KEY } from './instance-scenario';
export type { InstanceKey, InstanceScenario, JsonValue } from './instance-scenario';

// factories/players.ts
export { insertPlayer, insertUnmappedPlayer, leaguePlayerId } from './factories/players';
export type { LeaguePlayer, PlayerFactoryOptions, PlayerRow } from './factories/players';
export { setOwnerParam } from './factories/params';

// factories/taxonomy.ts
export { BIRTHDAY, insertCalendarType, insertEventType, MEDIA_STORM } from './factories/taxonomy';
export type { EventTypeRow } from './factories/taxonomy';

// factories/events.ts
export { insertDetectedEvent, insertEventSource, insertHistoricalEvent } from './factories/events';
export type {
  EventFactoryOptions,
  EventRow,
  EventSourceRow,
  SourceFactoryOptions,
} from './factories/events';

// factories/backtests.ts
export { insertImport, insertRequest } from './factories/backtests';
export type {
  ImportFactoryOptions,
  ImportRow,
  RequestFactoryOptions,
  RequestRow,
  TypePeriod,
} from './factories/backtests';

// factories/games.ts
export { insertBoxScores, insertLeagueSeason } from './factories/games';
export type { BoxScoreFactoryOptions } from './factories/games';

// factories/sensitivity.ts
export { insertValidCase } from './factories/sensitivity';
export type { CaseFactoryOptions, CaseRow } from './factories/sensitivity';

// --- players-taxonomy ------------------------------------------------------------

// --- backtest-import -------------------------------------------------------------

// --- statistics-sensitivity ------------------------------------------------------

// factories/profiles.ts
export {
  buildProfile,
  buildTrend,
  insertProfile,
  insertTrend,
  insertValueVersion,
  insertVerdictChange,
} from './factories/profiles';
export type { CalculationSubject, ViewShape } from './factories/profiles';
// factories/profile-cases.ts
export { DEFAULT_PARAMS } from './factories/profile-cases';
export type { CalculationScope, ProfileValues } from './factories/profile-cases';
// worlds/statistics-sensitivity-lot1.ts
export {
  birthdayOnNextGameDay,
  playerWithEveryStatus,
  trendWithHistory,
} from './worlds/statistics-sensitivity-lot1';
export type {
  BirthdayGame,
  ByView,
  PlayerWithEveryStatus,
  TrendWithHistory,
} from './worlds/statistics-sensitivity-lot1';
// worlds/statistics-sensitivity-lot1-settled.ts
export { statisticsSensitivityLot1 } from './worlds/statistics-sensitivity-lot1-settled';
export type { WorldBase } from './worlds/statistics-sensitivity-lot1-settled';

// --- collection-detection --------------------------------------------------------

// factories/collection.ts
export {
  insertArticle,
  insertCollectionRun,
  insertDailyCount,
  insertDeactivation,
  insertGap,
  insertPressSource,
  insertSighting,
  insertSourceRead,
} from './factories/collection';
export type { CollectionFactoryOptions } from './factories/collection';
// factories/detection.ts
export {
  insertArticleAttachment,
  insertArticlePart,
  insertClassificationFact,
  insertClassificationResult,
  insertDetectionRun,
  insertEventMark,
  insertEventStatusChange,
  insertExposureCount,
} from './factories/detection';
export type { DetectionFactoryOptions } from './factories/detection';
// worlds/collection-detection-lot2.ts
export {
  classificationQueueWithIncident,
  collectionDetectionLot2,
  playerWithExposureCounts,
} from './worlds/collection-detection-lot2';
// worlds/collection-detection-lot2-events.ts
export { detectedEventsWithEveryMark } from './worlds/collection-detection-lot2-events';
export type { DetectedEvents } from './worlds/collection-detection-lot2-events';
// worlds/collection-detection-lot2-collection.ts
export {
  keptNotRelevantArticles,
  pressSourcesInEveryStatus,
} from './worlds/collection-detection-lot2-collection';
export type { SourcesByStatus, SourceStatus } from './worlds/collection-detection-lot2-collection';
// worlds/collection-detection-lot2-runs.ts
export { collectionRunsWithAFailedSource } from './worlds/collection-detection-lot2-runs';

// --- alerts-tracking-telegram ----------------------------------------------------

// factories/alerts.ts
export {
  insertAlertSheet,
  insertExpectedGame,
  insertSheetCaveat,
  insertSheetEvent,
  insertSheetOutcome,
  insertSheetSection,
  insertSheetSnapshot,
  insertSheetUpdate,
} from './factories/alerts';
export type { AlertFactoryOptions } from './factories/alerts';

// factories/tracking.ts
export {
  insertAwaitingCase,
  insertAwaitingCaseWithEvent,
  insertCalendarCase,
  insertCategoryChange,
  insertDetectedTrackedCase,
  insertForecastVersion,
  insertRegroupingExit,
  insertTrackedCase,
  insertTrackedDecision,
  insertTrackedGameResult,
  readInStorageOrder,
  teamOneGameOn,
} from './factories/tracking';
export type {
  AwaitingCaseWithEventOptions,
  CalendarCaseOptions,
  CaseWithEvent,
  TrackingFactoryOptions,
} from './factories/tracking';

// factories/notifications.ts
export {
  insertLinkCode,
  insertMessageEvent,
  insertMessageFact,
  insertNotificationDailyCount,
  insertNotificationMessage,
  insertTelegramLink,
} from './factories/notifications';
export type { NotificationsFactoryOptions } from './factories/notifications';
// worlds/alerts-tracking-telegram-lot2.ts
export { alertsTrackingTelegramLot2 } from './worlds/alerts-tracking-telegram-lot2';
// worlds/alerts-tracking-telegram-lot2-validation.ts
export { alertsTrackingTelegramLot2Validation } from './worlds/alerts-tracking-telegram-lot2-validation';

// --- interface -------------------------------------------------------------------

// worlds/interface-lot1.ts
export { interfaceLot1 } from './worlds/interface-lot1';

// --- sensitive-crosscutting ------------------------------------------------------

// factories/withdrawal-ledger.ts
export {
  insertDeletedPlayerEntry,
  insertWithdrawalFingerprint,
  insertWithdrawnEventCount,
  ledgerEntryCounts,
} from './factories/withdrawal-ledger';
export type { LedgerEntryCounts } from './factories/withdrawal-ledger';

// worlds/sensitive-crosscutting-lot1.ts
export {
  BEREAVEMENT,
  databaseAtEightyFivePercent,
  everyQuotaLimitEntered,
  LAST_FULL_EXPORT_AT,
  noStatisticsUpdateForThreeDays,
  sensitiveCrosscuttingLot1,
  STATISTICS_UPDATED_AT,
  validatedBereavementType,
} from './worlds/sensitive-crosscutting-lot1';
// instances/own-lot2-event-everywhere.ts
export { ownLot2EventEverywhere } from './instances/own-lot2-event-everywhere';
export type { OwnLot2EventEverywhere } from './instances/own-lot2-event-everywhere';
// worlds/sensitive-crosscutting-lot2.ts
export {
  NEWS_COLLECTED_AT,
  noNewsCollectionForThreeDays,
  sensitiveCrosscuttingLot2,
} from './worlds/sensitive-crosscutting-lot2';
