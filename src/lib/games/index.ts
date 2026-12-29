// The public API of the game statistics (module map, section 2.4): the types of types.ts,
// then one slot per other file that the plan gives the module, with the operations
// it will export. A task adds its exports in its own file's slot only (section 9).

// types.ts
export type {
  BoxScoreRow,
  CasesChange,
  CasesChanges,
  FetchQueueHooks,
  FetchQueueItemRow,
  GameRow,
  MappingCandidateRow,
  NewBoxScoreRow,
  NewFetchQueueItemRow,
  NewGameRow,
  NewMappingCandidateRow,
  NewPlayerDirectoryEntryRow,
  NewPlayerDirectoryTeamRow,
  NewPlayerIndicatorRow,
  NewSeasonRow,
  NewSeriesRow,
  NewStatCorrectionRow,
  NewStatsSourceMappingRow,
  NewStatsSourceVersionRow,
  NewTeamRow,
  NewTeamSeasonRow,
  NewTeamSourceRefRow,
  PlayerDirectoryEntryRow,
  PlayerDirectoryTeamRow,
  PlayerIndicatorRow,
  SeasonRow,
  SeriesRow,
  StatCorrectionRow,
  StatisticsUpdateScope,
  StatsSourceMappingRow,
  StatsSourceVersionRow,
  TeamRow,
  TeamSeasonRow,
  TeamSourceRefRow,
} from './types';

// mapping.ts: confirmMapping, markMappingToEstablish, changeMapping
export {
  changeMapping,
  confirmMapping,
  establishedMappings,
  markMappingToEstablish,
  refreshPendingCandidates,
} from './mapping';
export type {
  AlreadyFollowed,
  ConfirmedMapping,
  ConfirmRefusal,
  MappingEstablished,
  MappingNotFound,
  MappingToEstablish,
  NewCandidates,
  PlayerNotFound,
  UnknownIdentity,
} from './mapping';
//   pending-mappings.ts, split from mapping.ts for its size: pendingMappings
export { pendingMappings } from './pending-mappings';
export type { PendingMapping, StoredCandidate } from './pending-mappings';

// directory.ts: namesToSearch, searchCandidates, storeDirectory
export { namesToSearch, searchCandidates, storeDirectory } from './directory';
export type { Candidate, FollowedAs, UnknownTeams } from './directory';

// teams.ts: team, teams, teamHistory
export { team, teamHistory, teams, updateTeamFromGames } from './teams';
export type { TeamName, TeamUpdate } from './teams';
// player-records.ts, split from teams.ts: the player file's records
export { applyPlayerRecord } from './player-records';
export type { PlayerRecordRead, RecordUpdate } from './player-records';

// ingest.ts: refreshIndicators

// first-covered-season.ts: firstCoveredSeason
export { firstCoveredSeason } from './first-covered-season';

// completeness.ts: completeThrough
export { completeness, completeThrough, consolidate, markUnavailable } from './completeness';
export type { DayCompleteness, DerivationContext, DerivedChange } from './completeness';
//   indicators.ts, split from completeness.ts for its size: refreshIndicators
export { refreshIndicators } from './indicators';
export type { RefreshedIndicators } from './indicators';

// fetch-queue.ts: processFetchQueue, enqueue, requestRefetch, nextDueAt, fetchProgress
export { enqueue, nextDueAt, processFetchQueue } from './fetch-queue';
export type { FetchNeed, FetchPriority, FetchQueueRun, FetchScope } from './fetch-queue';
//   fetch-lease.ts, split from fetch-queue.ts: the context of a run
export type { FetchQueueContext } from './fetch-lease';

// daily-update.ts: planDailyUpdate, publicationProbe, dailyUpdateState, lastUpdateAt
export { planDailyUpdate } from './daily-update';
export type { DailyUpdateFinding, DailyUpdateRun } from './daily-update';
//   daily-status.ts, split from daily-update.ts: the status lines and the home screen
export { dailyUpdateState, lastUpdateAt } from './daily-status';
export type { DailyUpdateState } from './daily-status';
//   daily-timing.ts, split from daily-update.ts: the wait for the source's refresh
export { competitionDayOf, publicationProbe, refreshReadiness } from './daily-timing';
export type {
  Readiness,
  RecentRun,
  RefreshFinding,
  RefreshProbeOutcome,
  WaitingUpdate,
} from './daily-timing';

// history.ts: requestHistory, seasonsComplete
export { requestHistory, requestInstallationRead, seasonsComplete } from './history';
export type { HistoryRequest, RequestedSeason, SeasonCounts, SourceNotConfigured } from './history';
//   refetch.ts, split from fetch-queue.ts: requestRefetch
export { requestRefetch } from './refetch';
export type { RefetchNeed, RefetchRefusal, RefetchScope } from './refetch';
//   refetch-choices.ts, for the refetch of the status screen: refetchChoices
export { refetchChoices } from './refetch-choices';
export type { RefetchChoices } from './refetch-choices';
//   fetch-progress.ts, split from fetch-queue.ts: fetchProgress
export { fetchProgress } from './fetch-progress';
export type { FetchProgress } from './fetch-progress';

// outage.ts: no export planned (the retries and the incident of the fetch queue)

// queries.ts: nextGame, gameLog, baselineInputs, teamRecords, seasonBaseline, indicators,
//   firstNbaGame, pendingMappings, seasonsOf, coveredSeasons, changedSince
export {
  baselineInputs,
  changedSince,
  coveredSeasons,
  firstNbaGame,
  gameLog,
  indicators,
  nextGame,
  seasonBaseline,
  seasonsOf,
  teamRecords,
} from './queries';
export type {
  BaselineInputs,
  BaselineQuery,
  CoveredSeason,
  ReadRefusal,
  TeamRecords,
} from './queries';
export { seasonSpans } from './stored-schedule';
export type { CoverageQuery, SeasonCoverage, StoredGame } from './stored-schedule';
// expected-games.ts, split from queries.ts: expectedGame, expectedGames, expectedGameUnknown
export { expectedGame, expectedGames, expectedGameUnknown } from './expected-games';
// calendar-inputs.ts, for the calendar derivation: calendarInputs
export { calendarInputs } from './calendar-inputs';
export type { CalendarInputs } from './calendar-inputs';
// next-games.ts, for the list of followed players: withNextGame
export { withNextGame } from './next-games';
export type { ScheduleNotRead } from './next-games';
