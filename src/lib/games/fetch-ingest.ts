// Stores, in the unit's transaction, what one fetch-queue unit read (module map §2.4,
// games; STA-42): each answer's version, then its rows through the file that owns them,
// the season's games through ingest.ts, its lines through lines.ts with the teams they
// give through teams.ts, its directory through directory.ts and the player file through
// player-records.ts; a "not modified" answer stores nothing. Gives what the rows changed
// for the hooks. Internal to games, used by fetch-store.ts.
import { and, asc, eq, isNull, ne, notInArray } from 'drizzle-orm';

import { boxScores, games, statsSourceMappings, statsSourceVersions } from '@/lib/db';
import { mapResult, ok } from '@/lib/result';

import { STATS_SOURCE, storeDirectory } from './directory';
import { casesChange, NO_CHANGE } from './fetch-changes';
import { ingestSeasonGames } from './ingest';
import { only } from './ingest-teams';
import { seasonPlayers } from './line-reads';
import { ingestLines } from './lines';
import { establishedMappings, refreshPendingCandidates } from './mapping';
import { applyPlayerRecord } from './player-records';
import { updateTeamFromGames } from './teams';

import type { UnknownTeams } from './directory';
import type { UnitChanges } from './fetch-changes';
import type { FetchQueueContext, LeasedUnit } from './fetch-lease';
import type { UnitAnswer } from './fetch-read';
import type { OtherSourceRefused } from './ingest';
import type { PlayerNotFound } from './mapping';
import type { StatsSourceVersionRow } from './types';
import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { PlayerId } from '@/lib/stats-engine';
import type {
  ConditionalRead,
  DirectoryEntry,
  PlayerRecord,
  PlayersRequest,
  SourceBoxScore,
  SourcePlayerId,
  SourceVersion,
} from '@/lib/stats-source';
import type { EpochMs } from '@/lib/time';

/**
 * A refusal of the unit's rows, which rolls the unit back: a team that the stored games do
 * not give yet, a player gone meanwhile, or a season that another source serves.
 */
export type StoreRefusal = UnknownTeams | PlayerNotFound | OtherSourceRefused;

/** What a unit's rows changed, and whether it stored any, after which the derivations run (CL-STA-12, STA-47). */
type Ingested = UnitChanges & Readonly<{ isStored: boolean }>;

/** One unit's answer to store, in the run that read it. */
type Ingestion<A extends UnitAnswer = UnitAnswer> = Readonly<{
  ctx: FetchQueueContext;
  unit: LeasedUnit;
  answer: A;
}>;

type AnswerOf<K extends UnitAnswer['kind']> = Extract<UnitAnswer, Readonly<{ kind: K }>>;

const NOTHING_STORED: Ingested = { ...NO_CHANGE, isStored: false };
const STORED: Ingested = { ...NO_CHANGE, isStored: true };

/**
 * Stores the version that an answer holding the file came with, read at `readAt`: the
 * season's row of the resource is written at its first such answer, and every later one
 * moves it on, so that the next read is conditional on it (STA-42, CL-STA-30).
 */
async function storeVersion(
  tx: Transaction,
  { answer }: Ingestion,
  read: Readonly<{ resource: StatsSourceVersionRow['resource']; version: SourceVersion }>,
): Promise<void> {
  const row = { version: read.version, fetchedAt: new Date(answer.readAt) };
  await tx
    .insert(statsSourceVersions)
    .values({ statsSource: STATS_SOURCE, resource: read.resource, season: answer.season, ...row })
    .onConflictDoUpdate({
      target: [
        statsSourceVersions.statsSource,
        statsSourceVersions.resource,
        statsSourceVersions.season,
      ],
      set: row,
    });
}

/**
 * A season's games, teams and coverage (STA-05, STA-32): the new and modified games change
 * the baselines, absence counts and opponent records of every followed player's cases.
 */
async function ingestGames(
  tx: Transaction,
  ingestion: Ingestion<AnswerOf<'season_games'>>,
): Promise<Result<Ingested, StoreRefusal>> {
  const { ctx, answer } = ingestion;
  if (answer.games.kind === 'not_modified') {
    return ok(NOTHING_STORED);
  }
  await storeVersion(tx, ingestion, { resource: 'season_games', version: answer.games.version });
  const mappings = await establishedMappings(tx);
  const ingested = await ingestSeasonGames(tx, {
    season: answer.season,
    statsSource: STATS_SOURCE,
    answer: answer.games.data,
    fetchedAt: answer.readAt,
    taskRunId: ctx.taskRunId,
  });
  return mapResult(ingested, ({ newGameIds, modifiedGameIds }) => {
    const changed = casesChange('baseline_updated', {
      playerIds: Array.from(mappings, ([playerId]) => playerId),
      gameIds: [...newGameIds, ...modifiedGameIds],
    });
    return { ...STORED, cases: changed === null ? [] : [changed] };
  });
}

/** A season's directory, then the candidates of the mappings to establish that it may add (STA-03, JOU-10). */
async function ingestDirectory(
  tx: Transaction,
  ingestion: Ingestion,
  directory: ConditionalRead<readonly DirectoryEntry[]>,
): Promise<Result<Ingested, StoreRefusal>> {
  if (directory.kind === 'not_modified') {
    return ok(NOTHING_STORED);
  }
  const stored = await storeDirectory(tx, {
    season: ingestion.answer.season,
    entries: directory.data,
  });
  if (!stored.ok) {
    return stored;
  }
  await storeVersion(tx, ingestion, { resource: 'season_players', version: directory.version });
  await refreshPendingCandidates(tx);
  return ok(STORED);
}

/**
 * The players, but those of `except`, with a line of `season` that holds data, a
 * placeholder of an unavailable sheet not counted, in the order of their identifiers.
 */
async function playersWithLines(
  tx: Transaction,
  season: string,
  except: readonly PlayerId[],
): Promise<readonly PlayerId[]> {
  const holdsData = ne(boxScores.status, 'unavailable');
  const rows = await tx
    .selectDistinct({ playerId: boxScores.playerId })
    .from(boxScores)
    .innerJoin(games, eq(games.id, boxScores.gameId))
    .where(and(eq(games.season, season), holdsData, notInArray(boxScores.playerId, [...except])))
    .orderBy(asc(boxScores.playerId));
  return rows.map((row) => row.playerId);
}

/**
 * The players whose lines a manual refetch of one game stores: those whom a read of the
 * season gave lines already, whose lines of that game it corrects (STA-44). A player not
 * read yet, newly mapped for instance, gets his whole season at the next read of the file,
 * which sends no version for him, never one game of it that would count him as read
 * (STA-42, CL-STA-04).
 */
async function refetchedPlayers(tx: Transaction, request: PlayersRequest): Promise<PlayersRequest> {
  const players = await seasonPlayers(tx, request);
  const isRead = (ref: SourcePlayerId): boolean => {
    const playerId = players.bySource.get(ref);
    return playerId !== undefined && players.read.has(playerId);
  };
  return { ...request, players: request.players.filter((ref) => isRead(ref)) };
}

/** The lines that a unit stores: those of its game for a manual refetch of one game (STA-44), else all. */
async function linesOf(
  tx: Transaction,
  unit: LeasedUnit,
  lines: readonly SourceBoxScore[],
): Promise<readonly SourceBoxScore[]> {
  if (unit.gameId === null) {
    return lines;
  }
  const { ref } = only(
    await tx.select({ ref: games.sourceGameRef }).from(games).where(eq(games.id, unit.gameId)),
  );
  return lines.filter((line) => line.game === ref);
}

/** Whether an update of a player's team changed his team history. */
type TeamUpdate = Readonly<{ playerId: PlayerId; isHistoryChanged: boolean }>;

/** The players whose team history an update changed, in the order of the updates. */
const historyChangedOf = (updates: readonly TeamUpdate[]): readonly PlayerId[] =>
  updates.filter(({ isHistoryChanged }) => isHistoryChanged).map(({ playerId }) => playerId);

/** The team that each player's games give, applied after his lines (JOU-13); the players whose team history changed. */
async function updateTeams(
  tx: Transaction,
  playerIds: readonly PlayerId[],
): Promise<Result<readonly PlayerId[], PlayerNotFound>> {
  const updates: TeamUpdate[] = [];
  for (const playerId of playerIds) {
    const update = await updateTeamFromGames(tx, playerId);
    if (!update.ok) {
      return update;
    }
    updates.push({ playerId, isHistoryChanged: update.value.teamHistoryChanged });
  }
  return ok(historyChangedOf(updates));
}

/**
 * A season's lines (STA-08, STA-33, STA-34): corrected lines are a statistics correction,
 * new or changed ones new cases (CL-SEN-17); the teams they give follow (JOU-13), and the
 * players whose first lines of the season they store get their history derived (CL-STA-25).
 */
async function ingestSeasonLines(
  tx: Transaction,
  { unit, answer }: Ingestion<AnswerOf<'season_box_scores'>>,
  data: readonly SourceBoxScore[],
): Promise<Result<Ingested, StoreRefusal>> {
  const before = await playersWithLines(tx, answer.season, []);
  const change = await ingestLines(tx, {
    request: unit.gameId === null ? answer.request : await refetchedPlayers(tx, answer.request),
    lines: await linesOf(tx, unit, data),
    isManualRefetch: unit.isManualRefetch,
  });
  const teams = await updateTeams(tx, change.changed.playerIds);
  const historyStored = await playersWithLines(tx, answer.season, before);
  const cases = [
    casesChange('stats_correction', change.corrected),
    casesChange('new_cases', change.changed),
  ].filter((item) => item !== null);
  return mapResult(teams, (changed) => ({
    cases,
    teamHistory: [...change.teamHistoryChanged, ...changed],
    historyStored,
    isStored: true,
  }));
}

/**
 * Stores the version of a season's lines: that of the file for a read that stores all its
 * lines; none for a manual refetch of one game, which stores that game's lines only, so that
 * the next read takes the whole file again (STA-42, STA-44). Its row is then written only at
 * the season's first answer, with no version, recording the file's first publication
 * (CL-STA-30).
 */
async function storeLinesVersion(
  tx: Transaction,
  ingestion: Ingestion,
  version: SourceVersion,
): Promise<void> {
  const { unit, answer } = ingestion;
  if (unit.gameId === null) {
    await storeVersion(tx, ingestion, { resource: 'season_box_scores', version });
    return;
  }
  await tx
    .insert(statsSourceVersions)
    .values({
      statsSource: STATS_SOURCE,
      resource: 'season_box_scores',
      season: answer.season,
      version: null,
      fetchedAt: new Date(answer.readAt),
    })
    .onConflictDoNothing();
}

/**
 * A season's lines and its directory, which come from one download (STA-42); storing the
 * directory writes the season's row at its first answer (CL-STA-23). A "not modified" file
 * stores nothing.
 */
async function ingestBoxScores(
  tx: Transaction,
  ingestion: Ingestion<AnswerOf<'season_box_scores'>>,
): Promise<Result<Ingested, StoreRefusal>> {
  const { answer } = ingestion;
  const directory = await ingestDirectory(tx, ingestion, answer.directory);
  if (!directory.ok || answer.lines.kind === 'not_modified') {
    return directory;
  }
  const { version, data } = answer.lines;
  await storeLinesVersion(tx, ingestion, version);
  return ingestSeasonLines(tx, ingestion, data);
}

/**
 * Whether the record is the first one read for the player's established identity: a new
 * mapping, or one that `changeMapping` emptied for another identity (CL-JOU-11, CL-JOU-25).
 */
async function isFirstRecord(tx: Transaction, playerId: PlayerId): Promise<boolean> {
  const [unread] = await tx
    .select({ id: statsSourceMappings.id })
    .from(statsSourceMappings)
    .where(
      and(
        eq(statsSourceMappings.playerId, playerId),
        eq(statsSourceMappings.statsSource, STATS_SOURCE),
        eq(statsSourceMappings.status, 'established'),
        isNull(statsSourceMappings.playerFileReadAt),
      ),
    );
  return unread !== undefined;
}

/**
 * Applies each record of the player file to the player whose identity the read asked,
 * after the box scores of the same run (JOU-13, CL-STA-27, CL-JOU-25). A record is no game,
 * so it never voids an entered change nor ends it unconfirmed (CL-JOU-03): it changes no
 * team history that `onTeamHistoryChanged` follows.
 */
async function applyRecords(
  tx: Transaction,
  {
    players,
    records,
    readAt,
  }: Readonly<{
    players: ReadonlyMap<SourcePlayerId, PlayerId>;
    records: readonly PlayerRecord[];
    readAt: EpochMs;
  }>,
): Promise<Result<undefined, StoreRefusal>> {
  const byIdentity = new Map(records.map((record) => [record.player, record]));
  for (const [ref, playerId] of players) {
    const record = byIdentity.get(ref);
    if (record === undefined) {
      continue;
    }
    const isFirst = await isFirstRecord(tx, playerId);
    const applied = await applyPlayerRecord(tx, {
      playerId,
      record,
      readAt,
      identityChanged: isFirst,
    });
    if (!applied.ok) {
      return applied;
    }
  }
  return ok(undefined);
}

/** The current season's player file, with its version (CL-STA-27, STA-42). */
async function ingestRecords(
  tx: Transaction,
  ingestion: Ingestion<AnswerOf<'player_records'>>,
): Promise<Result<Ingested, StoreRefusal>> {
  const { players, records, readAt } = ingestion.answer;
  if (records.kind === 'not_modified') {
    return ok(NOTHING_STORED);
  }
  await storeVersion(tx, ingestion, { resource: 'player_records', version: records.version });
  const applied = await applyRecords(tx, { players, records: records.data, readAt });
  return mapResult(applied, () => STORED);
}

/**
 * Stores what a unit read, in its transaction, through the file that owns each of its rows
 * (module map §2.4): a season's games, its lines and directory, a past season's directory,
 * or the player file. Gives what the rows changed, or the refusal that rolls the unit back.
 */
export async function ingestAnswer(
  tx: Transaction,
  ingestion: Ingestion,
): Promise<Result<Ingested, StoreRefusal>> {
  const { answer } = ingestion;
  switch (answer.kind) {
    case 'season_games': {
      return ingestGames(tx, { ...ingestion, answer });
    }
    case 'season_box_scores': {
      return ingestBoxScores(tx, { ...ingestion, answer });
    }
    case 'season_players': {
      return ingestDirectory(tx, ingestion, answer.directory);
    }
    case 'player_records': {
      return ingestRecords(tx, { ...ingestion, answer });
    }
  }
}
