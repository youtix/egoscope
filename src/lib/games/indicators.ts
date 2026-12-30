// The stored indicators of the player page and the first NBA game (module map §2.4, games;
// STA-46, STA-47, CL-STA-12), refreshed after each ingestion from stored data only, without
// a request to the source (STA-43), and the read of the followed players' stored lines and
// team membership that the derivations of completeness.ts share. Split from completeness.ts,
// which the plan gives these derivations, to keep each file within the size limit.
import { and, asc, eq, gte, inArray, sql } from 'drizzle-orm';

import {
  followedPlayers,
  games,
  playerDirectoryEntries,
  playerIndicators,
  statsSourceMappings,
  statsSourceVersions,
} from '@/lib/db';
import { firstNbaGameOf, indicatorsOf } from '@/lib/stats-engine';
import { gameDay } from '@/lib/time';

import { STATS_SOURCE } from './directory';
import { instant, membershipFrom, membershipRowsOf, seasonSpans } from './stored-schedule';

import type { IndicatorMembership } from './stored-schedule';
import type { GameRow } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { CareerSeasons, LinesGame, PlayerId } from '@/lib/stats-engine';
import type { SourcePlayerId } from '@/lib/stats-source';
import type { EpochMs } from '@/lib/time';

type Executor = Database | Transaction;

/**
 * What refreshIndicators did: the players whose row it wrote, and those whose season the stored
 * spans cannot tell (CL-STA-28). A player whose box scores are awaited is in neither (CL-STA-12).
 */
export type RefreshedIndicators = Readonly<{
  refreshed: readonly PlayerId[];
  seasonNotRead: readonly PlayerId[];
}>;

/** A followed player with an established mapping, his source identity, stored lines and team membership (CL-STA-05). */
type MappedPlayer = IndicatorMembership & Readonly<{ playerId: PlayerId; sourcePlayerRef: string }>;

/** A stored game as the schedule rules of the engine read it (CL-STA-04). */
export const linesGameOf = (row: GameRow): LinesGame => ({
  ...row,
  finalScore:
    row.homeScore === null || row.awayScore === null
      ? null
      : { home: row.homeScore, away: row.awayScore },
  scheduledStartAt: instant(row.scheduledStartAt),
});

/**
 * The established mappings of the source in use that the caller's transaction can lock at
 * once, in ascending player id. It first locks the followed players' rows `FOR KEY SHARE`,
 * then those players' mappings `FOR SHARE`, both `SKIP LOCKED`, so that neither read ever
 * waits (STA-46, STA-47, CL-JOU-11, CL-STA-12). A player's row lock holds off what takes
 * that row `for update`, such as `players.deleteRows`, whose cascades delete his indicators
 * row before his mapping; `FOR SHARE` on the mapping holds off every update of it, one
 * that touches no key column included, which `FOR KEY SHARE` would let through.
 */
async function lockedMappings(tx: Transaction): Promise<ReadonlyMap<PlayerId, SourcePlayerId>> {
  const free = await tx
    .select({ id: followedPlayers.id })
    .from(followedPlayers)
    .for('key share', { skipLocked: true });
  const freeIds = free.map(({ id }) => id);
  const rows = await tx
    .select({
      playerId: statsSourceMappings.playerId,
      ref: sql<SourcePlayerId>`${statsSourceMappings.sourcePlayerRef}`,
    })
    .from(statsSourceMappings)
    .where(
      and(
        eq(statsSourceMappings.statsSource, STATS_SOURCE),
        eq(statsSourceMappings.status, 'established'),
        inArray(statsSourceMappings.playerId, freeIds),
      ),
    )
    .orderBy(asc(statsSourceMappings.playerId))
    .for('share', { skipLocked: true });
  return new Map(rows.map((row) => [row.playerId, row.ref]));
}

/**
 * Every followed player with an established mapping whose rows the caller's transaction can
 * lock, in id order, with his stored lines and his team membership from them and from his
 * team history (CL-STA-05), as the reads build them. Four queries, of which the first two
 * lock the player's row and then his mapping until the transaction ends, before any line:
 * a derivation writes rows for the identities it read, and a `changeMapping` or a
 * `confirmMapping` that comes meanwhile would otherwise let it store, for a player whose
 * mapping is to establish, the indicators and the first NBA game of the former identity,
 * which readers that do not join the mapping, such as `firstNbaGame`, would then give
 * (STA-46, STA-47, CL-JOU-11, CL-STA-12). One that comes after these reads waits for the
 * transaction's end: a change then deletes the row written here, and a confirmation's mapping
 * is the one the next derivation reads.
 *
 * A player whose row another transaction holds `for update` (a deletion, a status or team
 * change, a calendar derivation of his, another unit that stored his lines) or whose mapping
 * it holds (a change, a confirmation, a player file) is left out: the caller writes no row
 * for him and keeps the one he has, until a later unit that stores an answer derives him.
 * A change that commits before the read gives him no established mapping.
 *
 * Lock order, the deletion included. These locks take the player's row, then the mapping,
 * and the refresh then writes the indicators row. `changeMapping` takes the mapping, then
 * the indicators row, so both take the mapping first. `players.deleteRows` takes the
 * player's row, then by its cascades the indicators row before the mapping. The player file
 * takes the mapping, then the player's row. The journal entry that `changeMapping` and
 * `confirmMapping` write last takes a key share lock on the player's row, after the mapping
 * as the player file does, while the deletion, which takes the other order, is one action of
 * the same owner. No one order suits them all, which is why neither lock here is waited for:
 * whoever wants a row locked here waits for this transaction's end, and this transaction
 * waits for none of them at these two reads. A later write of it can still wait for another
 * unit: one that marks unavailable a line which a unit beside it is inserting deadlocks with
 * it when that unit then locks the player for update; the scheduler's single pass runs one
 * unit at a time.
 */
export async function mappedPlayers(tx: Transaction): Promise<readonly MappedPlayer[]> {
  const mappings = await lockedMappings(tx);
  const playerIds = Array.from(mappings, ([playerId]) => playerId);
  if (playerIds.length === 0) {
    return [];
  }
  const rows = await membershipRowsOf(tx, playerIds);
  return Array.from(mappings, ([playerId, sourcePlayerRef]) => ({
    playerId,
    sourcePlayerRef,
    ...membershipFrom(rows, playerId),
  }));
}

/**
 * The seasons whose directory lists each player, with whether their box scores are stored
 * for him: read since his mapping was established (CL-STA-12).
 */
async function listedSeasons(
  db: Executor,
): Promise<ReadonlyMap<PlayerId, CareerSeasons['listedSeasons']>> {
  const rows = await db
    .select({
      playerId: statsSourceMappings.playerId,
      season: playerDirectoryEntries.season,
      areBoxScoresStored: sql<boolean>`coalesce(${statsSourceVersions.fetchedAt} >= ${statsSourceMappings.establishedAt}, false)`,
    })
    .from(playerDirectoryEntries)
    .innerJoin(
      statsSourceMappings,
      and(
        eq(statsSourceMappings.statsSource, playerDirectoryEntries.statsSource),
        eq(statsSourceMappings.sourcePlayerRef, playerDirectoryEntries.sourcePlayerRef),
      ),
    )
    .leftJoin(
      statsSourceVersions,
      and(
        eq(statsSourceVersions.statsSource, playerDirectoryEntries.statsSource),
        eq(statsSourceVersions.resource, 'season_box_scores'),
        eq(statsSourceVersions.season, playerDirectoryEntries.season),
      ),
    );
  const bySeason = new Map<PlayerId, CareerSeasons['listedSeasons'][number][]>();
  for (const { playerId, ...season } of rows) {
    bySeason.set(playerId, [...(bySeason.get(playerId) ?? []), season]);
  }
  return bySeason;
}

/**
 * Whether the directory of `season` lists the player while its box scores are not stored for
 * them (CL-STA-12): stored data alone cannot yet tell a player who played no game of that
 * season from one whose games are still to read (STA-46).
 */
const isAwaitingBoxScores = (listed: CareerSeasons['listedSeasons'], season: string): boolean =>
  listed.some((one) => one.season === season && !one.areBoxScoresStored);

/** The instant from which his team games may be games missed: his last game played, or the start of his first stint when he has played none. */
function missedFrom({ lines, stints }: MappedPlayer): number {
  return lines.length > 0
    ? Math.max(...lines.map(({ scheduledStartAt }) => scheduledStartAt))
    : Math.min(Infinity, ...stints.map(({ from }) => from));
}

/** The games after which some player's team games may be games missed, as the engine reads them. */
async function scheduleSince(
  tx: Transaction,
  players: readonly MappedPlayer[],
  now: EpochMs,
): Promise<readonly LinesGame[]> {
  const since = Math.min(now, ...players.map((player) => missedFrom(player)));
  const rows = await tx
    .select()
    .from(games)
    .where(gte(games.scheduledStartAt, new Date(since)));
  return rows.map((row) => linesGameOf(row));
}

const EXCLUDED = {
  indicatorSeason: sql`excluded.indicator_season`,
  gamesPlayedThisSeason: sql`excluded.games_played_this_season`,
  averageMinutesThisSeason: sql`excluded.average_minutes_this_season`,
  lastGamePlayedId: sql`excluded.last_game_played_id`,
  lastGamePlayedOn: sql`excluded.last_game_played_on`,
  consecutiveTeamGamesMissed: sql`excluded.consecutive_team_games_missed`,
  firstNbaGameId: sql`excluded.first_nba_game_id`,
  firstNbaGameOn: sql`excluded.first_nba_game_on`,
  computedAt: sql`excluded.computed_at`,
};

/**
 * Stores, for every player that `mappedPlayers` gives, the indicators of the player page:
 * games played and average minutes of the season covered, last game played and consecutive
 * team games missed since (STA-46, CL-STA-21); and his first NBA game, null for "date
 * unknown" while the box scores of a season listing him are not stored or when his
 * earliest listed season is `firstCoveredSeason`, the stats-source port's constant
 * (STA-47, CL-STA-12); from stored data only (STA-43). A player whose season the stored
 * spans cannot tell keeps his row as it is (CL-STA-28). So does a player whom the
 * directory of the season covered lists while its box scores are not stored for them, read
 * since their mapping was established (STA-46, CL-STA-12): a player without a row gets
 * none, so that no reader takes lines still to read for games missed, and neither list
 * names that player. The rows that `mappedPlayers` locks stay locked until the caller's
 * transaction ends, so that no reader takes the values of a former identity (STA-46,
 * STA-47, CL-JOU-11, CL-STA-12): it states the rule, the players left out and the lock
 * order.
 */
export async function refreshIndicators(
  tx: Transaction,
  { now, firstCoveredSeason }: Readonly<{ now: EpochMs; firstCoveredSeason: string }>,
): Promise<RefreshedIndicators> {
  const players = await mappedPlayers(tx);
  if (players.length === 0) {
    return { refreshed: [], seasonNotRead: [] };
  }
  const seasons = await seasonSpans(tx);
  const listed = await listedSeasons(tx);
  const schedule = { games: await scheduleSince(tx, players, now), seasons };
  const computedAt = new Date(now);
  const seasonNotRead: PlayerId[] = [];
  const rows = players.flatMap((player) => {
    const career = { listedSeasons: listed.get(player.playerId) ?? [], firstCoveredSeason };
    const indicators = indicatorsOf(player, schedule, gameDay(now));
    const first = firstNbaGameOf(player.lines, career, seasons);
    if (!indicators.ok || !first.ok) {
      seasonNotRead.push(player.playerId);
      return [];
    }
    if (isAwaitingBoxScores(career.listedSeasons, indicators.indicators.indicatorSeason)) {
      return [];
    }
    const { firstNbaGame } = first;
    return {
      playerId: player.playerId,
      ...indicators.indicators,
      firstNbaGameId: firstNbaGame?.firstNbaGameId ?? null,
      firstNbaGameOn: firstNbaGame?.firstNbaGameOn ?? null,
      computedAt,
    };
  });
  if (rows.length > 0) {
    await tx
      .insert(playerIndicators)
      .values(rows)
      .onConflictDoUpdate({ target: playerIndicators.playerId, set: EXCLUDED });
  }
  return { refreshed: rows.map(({ playerId }) => playerId), seasonNotRead };
}
