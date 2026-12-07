import 'server-only';

import { withBacktestStatus } from '@/lib/backtests';
import { followedPlayers } from '@/lib/db';
import { teams, withNextGame } from '@/lib/games';
import { getParam } from '@/lib/params';
import { list } from '@/lib/players';
import { withValidCaseTotal } from '@/lib/sensitivity';

import type { PlayerBacktestState } from '@/lib/backtests';
import type { Database } from '@/lib/db';
import type { TeamName } from '@/lib/games';
import type { PlayerStatus } from '@/lib/players';
import type { NextGame, NoGameScheduled } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/** The names of the parameters of the screen's address: the status shown, the name searched and the page. */
export const PARAMS = { status: 'status', search: 'q', page: 'page' } as const;

/** The statuses that the filter offers, in the order of JOU-15; the first is shown by default (JOU-28). */
export const STATUSES: readonly PlayerStatus[] = ['active', 'paused', 'withdrawn'];

/** The players asked for: their status, the name searched, empty for none, and the page. */
export type PlayersQuery = Readonly<{ status: PlayerStatus; search: string; page: number }>;

/** The screen's address parameters, as Next.js gives them. */
type AddressParams = Readonly<Record<string, string | string[] | undefined>>;

/**
 * The players that the address asks for (JOU-28, IHM-18): the status it names, the
 * active players otherwise; the name searched; and the page, which the read turns into
 * the first one when it is not a whole number of at least 1.
 */
export function playersQueryOf(params: AddressParams): PlayersQuery {
  const status = STATUSES.find((value) => value === params[PARAMS.status]);
  const search = params[PARAMS.search];
  return {
    status: status ?? 'active',
    search: typeof search === 'string' ? search : '',
    page: Number(params[PARAMS.page]),
  };
}

/** One player of the list as the screen shows him (JOU-28, IHM-21). */
export type PlayerLine = Readonly<{
  id: string;
  displayName: string;
  /**
   * His current team, under the names of the latest season stored; null without a team,
   * or with a team that the latest season no longer lists, which plays no more.
   */
  team: TeamName | null;
  status: PlayerStatus;
  backtest: PlayerBacktestState;
  validCaseCount: number;
  /** His next game, or why he has none; null while the schedule of the day is not read. */
  nextGame: NextGame | NoGameScheduled | null;
}>;

/** A page of the list, what it was asked for, and what the screen needs around it. */
export type PlayersPage = Readonly<{
  query: PlayersQuery;
  players: readonly PlayerLine[];
  hasNextPage: boolean;
  /** Whether any player is followed, whatever his status: none gives the empty state of IHM-54. */
  hasFollowedPlayers: boolean;
  /** The owner's time zone, in which the next games are written. */
  zone: string;
}>;

/** Whether any player is followed, whatever his status: a lookup of one row at most. */
async function isAnyPlayerFollowed(db: Database): Promise<boolean> {
  const rows = await db.select({ id: followedPlayers.id }).from(followedPlayers).limit(1);
  return rows.length > 0;
}

/**
 * The page of the list of followed players that `query` asks for, at `at` (JOU-28,
 * IHM-18, IHM-21, IHM-54, CL-JOU-14, CL-JOU-23): each player with his current team, his
 * status, his backtest status, his total of valid cases and his next game. The reads are
 * batched, one per module for the whole page and none per player; an empty page instead
 * says whether any player is followed at all.
 */
export async function readPlayers(
  db: Database,
  query: PlayersQuery,
  at: EpochMs,
): Promise<PlayersPage> {
  const listed = await list(db, query);
  const asked = { ...query, page: listed.page };
  const zone = await getParam(db, 'display.timeZone');
  if (listed.players.length === 0) {
    const hasFollowedPlayers = await isAnyPlayerFollowed(db);
    return { query: asked, players: [], hasNextPage: false, hasFollowedPlayers, zone };
  }
  const withBacktests = await withBacktestStatus(db, listed.players);
  const withCases = await withValidCaseTotal(db, withBacktests);
  const withGames = await withNextGame(db, withCases, at);
  const withNextGames: readonly ((typeof withCases)[number] & Pick<PlayerLine, 'nextGame'>)[] =
    withGames.ok ? withGames.value : withCases.map((player) => ({ ...player, nextGame: null }));
  const latestTeams = await teams(db);
  const teamById = new Map(latestTeams.map((team) => [team.teamId, team]));
  const players = withNextGames.map(({ currentTeamId, ...player }) => ({
    ...player,
    team: currentTeamId === null ? null : (teamById.get(currentTeamId) ?? null),
  }));
  return { query: asked, players, hasNextPage: listed.hasNextPage, hasFollowedPlayers: true, zone };
}
