// The stored indicators of the player page and the first NBA game (module map §2.4, games;
// STA-46, STA-47, CL-STA-12), refreshed after each ingestion from stored data only, without
// a request to the source (STA-43), and the read of the followed players' stored lines and
// team membership that the derivations of completeness.ts share. Split from completeness.ts,
// which the plan gives these derivations, to keep each file within the size limit.
import { and, asc, eq, gte, sql } from 'drizzle-orm';

import {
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

/** What refreshIndicators did: the players whose row it wrote, and those whose season the stored spans cannot tell (CL-STA-28). */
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
 * The established mappings of the source in use, in ascending player id, read `FOR SHARE`
 * in the caller's transaction: the read of `establishedMappings`, with a lock that
 * conflicts with the row locks of the writes that change a mapping (STA-46, STA-47,
 * CL-JOU-11, CL-STA-12). `FOR SHARE` also conflicts with an update that touches no key
 * column, which `FOR KEY SHARE` would let through.
 */
async function lockedMappings(tx: Transaction): Promise<ReadonlyMap<PlayerId, SourcePlayerId>> {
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
      ),
    )
    .orderBy(asc(statsSourceMappings.playerId))
    .for('share');
  return new Map(rows.map((row) => [row.playerId, row.ref]));
}

/**
 * Every followed player with an established mapping, in id order, with his stored lines and
 * his team membership from them and from his team history (CL-STA-05), as the reads build
 * them. Three queries, the first of which reads the mappings `FOR SHARE` until the caller's
 * transaction ends, before any line (STA-46, STA-47, CL-JOU-11, CL-STA-12): a derivation
 * writes rows for the identities it read, and a `changeMapping` or a `confirmMapping` that
 * comes meanwhile would otherwise let it store, for a player whose mapping is to establish,
 * the indicators and the first NBA game of the former identity, which readers that do not
 * join the mapping, such as `firstNbaGame`, would then give. The share locks come with the
 * derivations' first read of the mappings, after every write of the ingestion in the same
 * transaction (the unit's rows, which lock and update the mapping row of a player file), and
 * in ascending player id; a change that comes after waits for the unit's commit, then deletes
 * the row that the refresh wrote, and a confirmation waits too, then its new mapping is the
 * one the next derivation reads. A derivation that comes after a change committed reads the
 * mapping as to establish and writes nothing for that player. Lock order: the mapping row
 * first, then the indicators row, as `changeMapping` takes them (its update of the mapping,
 * then its delete of the row). `players.deleteRows` takes them the other way round, since its
 * cascades delete the indicators row before the mapping row: a deletion that comes between
 * this read and the upsert of a withdrawn player's row ends one of the two transactions with
 * a deadlock (40P01). The players' rows are not ordered against the mapping rows either: a
 * unit that holds a player's row, his team updated, and one that applies the player file,
 * which locks his mapping first, can deadlock when two runs read the queue at once.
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
 * Stores, for every followed player with an established mapping, the indicators of the
 * player page: games played and average minutes of the season covered, last game played and
 * consecutive team games missed since (STA-46, CL-STA-21); and his first NBA game, null for
 * "date unknown" while the box scores of a season listing him are not stored or when his
 * earliest listed season is `firstCoveredSeason`, the stats-source port's constant (STA-47,
 * CL-STA-12); from stored data only (STA-43). A player whose season the stored spans cannot
 * tell keeps his row as it is (CL-STA-28). The mappings it reads are locked for share until
 * the caller's transaction ends, so that no reader takes the values of a former identity
 * (STA-46, STA-47, CL-JOU-11, CL-STA-12): `mappedPlayers` states the rule, the waits and the
 * lock order.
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
