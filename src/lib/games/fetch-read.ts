// Reads one leased unit of the fetch queue from the statistics source (module map §2.4,
// games): the version that each read sends (STA-42, games-and-statistics §1.9), every call
// through the quota guard at the unit's level (STA-39), and the cursor from which a run
// that takes the unit over resumes (TRV-30). It stores nothing of the answers, which
// fetch-store.ts stores in the unit's transaction. Internal to games, used by fetch-queue.ts.
import { and, eq, gt } from 'drizzle-orm';
import { z } from 'zod';

import { fetchQueueItems, statsSourceMappings, statsSourceVersions } from '@/lib/db';
import { withQuota } from '@/lib/quotas';
import { now, toEpochMs } from '@/lib/time';

import { STATS_SOURCE } from './directory';
import { establishedMappings } from './mapping';
import { classifyAnswer } from './outage';

import type { FetchQueueContext, LeasedUnit } from './fetch-lease';
import type { Answered } from './outage';
import type { StatsSourceVersionRow } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { Deferred } from '@/lib/quotas';
import type { Result } from '@/lib/result';
import type { PlayerId } from '@/lib/stats-engine';
import type {
  CallContext,
  ConditionalRead,
  DirectoryEntry,
  PlayerRecord,
  PlayersRequest,
  Season,
  SeasonGames,
  SourcePlayerId,
  SourceVersion,
  StatsSource,
  StatsSourceOutcome,
} from '@/lib/stats-source';
import type { EpochMs } from '@/lib/time';

/** The answer of the box-score read, as the port types it. */
type LinesRead = Extract<
  Awaited<ReturnType<StatsSource['getSeasonBoxScores']>>,
  { ok: true }
>['value'];

/** A setback of the source, which outage.ts settles. */
type Setback = Answered['answer'];

/** What the reads of a unit answered, by its kind. */
type AnswerPart =
  | Readonly<{ kind: 'season_games'; games: ConditionalRead<SeasonGames> }>
  | Readonly<{
      kind: 'season_box_scores';
      request: PlayersRequest;
      lines: LinesRead;
      directory: ConditionalRead<readonly DirectoryEntry[]>;
    }>
  | Readonly<{ kind: 'season_players'; directory: ConditionalRead<readonly DirectoryEntry[]> }>
  | Readonly<{
      kind: 'player_records';
      players: ReadonlyMap<SourcePlayerId, PlayerId>;
      records: ConditionalRead<readonly PlayerRecord[]>;
    }>;

/** What a unit's reads answered, for its season, read at `readAt`, the instant its players were taken. */
export type UnitAnswer = Readonly<{ season: Season; readAt: EpochMs }> & AnswerPart;

/**
 * What reading a unit gave: its answers, a setback of the source, no player to ask at
 * `readAt`, or, with no call made, the lines of a season whose games are not stored yet.
 */
export type UnitReading =
  | Readonly<{ kind: 'answered'; answer: UnitAnswer }>
  | Readonly<{ kind: 'setback'; answer: Setback; season: Season }>
  | Readonly<{ kind: 'nothing_to_read'; readAt: EpochMs }>
  | Readonly<{ kind: 'games_not_stored'; season: Season }>;

/** One unit's read: the run, the unit, its season, the instant its players are taken and the context its calls share. */
type Read = Readonly<{
  ctx: FetchQueueContext;
  unit: LeasedUnit;
  season: Season;
  readAt: EpochMs;
  call: CallContext;
}>;

type Reading<T> = Result<StatsSourceOutcome<T>, Deferred>;

/** The answer of the player-file read, as the port types it. */
type RecordsRead = ConditionalRead<readonly PlayerRecord[]>;

/** A player-file read: the players by identity, the request, and the identities no file listed. */
type RecordsAsked = Readonly<{
  players: ReadonlyMap<SourcePlayerId, PlayerId>;
  request: PlayersRequest;
  notListed: readonly SourcePlayerId[];
}>;

// What one call is expected to use: one file request (CL-STA-15).
const ONE_FILE = { requests: 1 };
/** The highest level of STA-40 that may use the reserve of the quota (STA-39). */
export const LAST_RESERVED_LEVEL = 2;
// The cursor of a player-file unit: the identities that no file lists, asked no more.
const NOT_LISTED = z.array(z.string());

/** The stored version of `resource` for `season`, if the source ever answered it (STA-42, CL-STA-30). */
export async function storedVersion(
  db: Database | Transaction,
  resource: StatsSourceVersionRow['resource'],
  season: Season,
): Promise<StatsSourceVersionRow | undefined> {
  const [row] = await db
    .select()
    .from(statsSourceVersions)
    .where(
      and(
        eq(statsSourceVersions.statsSource, STATS_SOURCE),
        eq(statsSourceVersions.resource, resource),
        eq(statsSourceVersions.season, season),
      ),
    );
  return row;
}

/** Whether a mapping was established after `at`, for a player that a read taken at `at` did not ask for (games-and-statistics §1.9). */
export async function isMappedSince(db: Database | Transaction, at: EpochMs): Promise<boolean> {
  const since = new Date(at);
  const [newer] = await db
    .select({ id: statsSourceMappings.id })
    .from(statsSourceMappings)
    .where(
      and(
        eq(statsSourceMappings.statsSource, STATS_SOURCE),
        eq(statsSourceMappings.status, 'established'),
        gt(statsSourceMappings.establishedAt, since),
      ),
    )
    .limit(1);
  return newer !== undefined;
}

/**
 * The version that a read of `resource` sends (STA-42, games-and-statistics §1.9): none for
 * a manual refetch, which forces consolidated data, nor before a first answer; none either
 * for the players' resources, lines and player file, when a mapping was established after
 * the stored version was read, so that the player it adds gets his data at once; the stored
 * version otherwise, so that an unchanged file answers "not modified".
 */
async function knownVersion(
  { ctx, unit, season }: Read,
  resource: LeasedUnit['kind'],
): Promise<SourceVersion | null> {
  const stored = await storedVersion(ctx.db, resource, season);
  if (stored === undefined || unit.isManualRefetch) {
    return null;
  }
  const isByPlayer = resource === 'season_box_scores' || resource === 'player_records';
  const isNewlyMapped =
    isByPlayer && (await isMappedSince(ctx.db, toEpochMs(stored.fetchedAt.getTime())));
  return isNewlyMapped ? null : stored.version;
}

/**
 * Makes one call of the unit through the quota guard (STA-39, TRV-04): levels 1 and 2 may
 * use the reserve kept for them, the other levels are deferred before it.
 */
async function guarded<T>(
  { ctx, unit, call }: Read,
  operation: (callContext: CallContext) => Promise<StatsSourceOutcome<T>>,
): Promise<Reading<T>> {
  const isReserved = unit.priority <= LAST_RESERVED_LEVEL;
  return withQuota(
    ctx.db,
    { service: 'statsSource', estimate: ONE_FILE, priority: isReserved },
    async () => operation(call),
  );
}

/**
 * The data of a call, or the setback it met (CL-STA-15): a deferral or a refusal for quota,
 * an outage, a changed or missing file, or an interrupted call. The one normal answer that
 * is no data names players that no file lists, which only the player file gives and its
 * read takes first.
 */
function dataOf<T>(reading: Reading<T>): Result<T, Setback> {
  if (reading.ok && reading.value.ok) {
    return { ok: true, value: reading.value.value };
  }
  const answer = classifyAnswer(reading);
  if (answer.kind === 'normal') {
    throw new Error('Only the player file names players that no file lists.');
  }
  return { ok: false, error: answer };
}

/** The reading of a unit whose reads answered. */
const answered = (read: Read, part: AnswerPart): UnitReading => ({
  kind: 'answered',
  answer: { ...part, season: read.season, readAt: read.readAt },
});

const setback = (read: Read, answer: Setback): UnitReading => ({
  kind: 'setback',
  answer,
  season: read.season,
});

/** A season's schedule, teams and coverage (STA-05). */
async function readGames(read: Read): Promise<UnitReading> {
  const { source } = read.ctx;
  const request = { season: read.season, knownVersion: await knownVersion(read, 'season_games') };
  const games = dataOf(await guarded(read, async (call) => source.getSeasonGames(call, request)));
  return games.ok
    ? answered(read, { kind: 'season_games', games: games.value })
    : setback(read, games.error);
}

/**
 * A season's lines of every player with an established mapping, then its directory, read
 * with the same version in the same call context, so that both come from one download of
 * the source's file (STA-42, module map §5). The lines of a season whose games file was
 * never stored are not downloaded: none of them would find its game, and their stored
 * version would hide them from every later read, so the unit waits for its games without a
 * call, which spares the quota a whole file (STA-08, STA-39, STA-42, CL-STA-25). Games are
 * stored only by the fetch, which writes that version, and no version is ever deleted.
 */
async function readBoxScores(read: Read): Promise<UnitReading> {
  const { source, db } = read.ctx;
  if ((await storedVersion(db, 'season_games', read.season)) === undefined) {
    return { kind: 'games_not_stored', season: read.season };
  }
  const mappings = await establishedMappings(db);
  const request = {
    season: read.season,
    players: Array.from(mappings, ([, ref]) => ref),
    knownVersion: await knownVersion(read, 'season_box_scores'),
  };
  const lines = dataOf(
    await guarded(read, async (call) => source.getSeasonBoxScores(call, request)),
  );
  if (!lines.ok) {
    return setback(read, lines.error);
  }
  const { season, knownVersion: sent } = request;
  const directory = dataOf(
    await guarded(read, async (call) =>
      source.getSeasonPlayers(call, { season, knownVersion: sent }),
    ),
  );
  return directory.ok
    ? answered(read, {
        kind: 'season_box_scores',
        request,
        lines: lines.value,
        directory: directory.value,
      })
    : setback(read, directory.error);
}

/** A past season's player directory alone, the one-time backfill (STA-03, CL-STA-29). */
async function readDirectory(read: Read): Promise<UnitReading> {
  const { source } = read.ctx;
  const request = { season: read.season, knownVersion: await knownVersion(read, 'season_players') };
  const directory = dataOf(
    await guarded(read, async (call) => source.getSeasonPlayers(call, request)),
  );
  return directory.ok
    ? answered(read, { kind: 'season_players', directory: directory.value })
    : setback(read, directory.error);
}

/** Records on the unit the identities that no file lists, so that a run that takes it over asks without them (TRV-30). */
async function saveNotListed(read: Read, notListed: readonly SourcePlayerId[]): Promise<void> {
  await read.ctx.db
    .update(fetchQueueItems)
    .set({ cursor: JSON.stringify(notListed) })
    .where(eq(fetchQueueItems.id, read.unit.id));
}

/** One read of the player file for the players of `request`, under quota. */
async function askOnce(read: Read, request: PlayersRequest): Promise<Reading<RecordsRead>> {
  return guarded(read, async (call) => read.ctx.source.getPlayerRecords(call, request));
}

/** The identities that the source says no file lists, or null for any other answer. */
function notFoundIn(reading: Reading<RecordsRead>): readonly SourcePlayerId[] | null {
  const isNotFound = reading.ok && !reading.value.ok && reading.value.error.kind === 'not_found';
  return isNotFound ? reading.value.error.players : null;
}

/**
 * Asks the player file for the players' records (CL-STA-27); when the source answers that
 * no file lists some of them, records them in the cursor and asks again without them
 * (module map §5), until no player is left to ask.
 */
async function askRecords(read: Read, asked: RecordsAsked): Promise<UnitReading> {
  let { request } = asked;
  const notListed = [...asked.notListed];
  while (request.players.length > 0) {
    const reading = await askOnce(read, request);
    const missing = notFoundIn(reading);
    if (missing === null) {
      const records = dataOf(reading);
      return records.ok
        ? answered(read, { kind: 'player_records', players: asked.players, records: records.value })
        : setback(read, records.error);
    }
    notListed.push(...missing);
    await saveNotListed(read, notListed);
    const players = request.players.filter((player) => !missing.includes(player));
    request = { ...request, players };
  }
  return { kind: 'nothing_to_read', readAt: read.readAt };
}

/**
 * The current season's player file for every player with an established mapping, but those
 * that the unit's cursor says no file lists (CL-STA-27, CL-STA-30, TRV-30).
 */
async function readRecords(read: Read): Promise<UnitReading> {
  const mappings = await establishedMappings(read.ctx.db);
  const players = new Map(Array.from(mappings, ([playerId, ref]) => [ref, playerId]));
  const notListed = read.unit.cursor === null ? [] : NOT_LISTED.parse(JSON.parse(read.unit.cursor));
  const request = {
    season: read.season,
    players: Array.from(mappings, ([, ref]) => ref).filter((ref) => !notListed.includes(ref)),
    knownVersion: await knownVersion(read, 'player_records'),
  };
  return askRecords(read, { players, request, notListed });
}

/**
 * Reads the unit that this run leased, its player file in `currentSeason`: each call under
 * quota, each read conditional on the version it sends (STA-39, STA-42).
 */
export async function readUnit(
  ctx: FetchQueueContext,
  { unit, currentSeason }: Readonly<{ unit: LeasedUnit; currentSeason: Season }>,
): Promise<UnitReading> {
  const call = { deadline: ctx.deadline, signal: ctx.signal };
  const read = { ctx, unit, season: unit.season ?? currentSeason, readAt: now(), call };
  switch (unit.kind) {
    case 'season_games': {
      return readGames(read);
    }
    case 'season_box_scores': {
      return readBoxScores(read);
    }
    case 'season_players': {
      return readDirectory(read);
    }
    case 'player_records': {
      return readRecords(read);
    }
  }
}
