import { asc, eq } from 'drizzle-orm';

import { followedPlayers, games, playerIndicators } from '@/lib/db';
import { pendingMappings } from '@/lib/games';
import { getParams } from '@/lib/params';
import { activeCount, statusGates } from '@/lib/players';
import { toEpochMs } from '@/lib/time';

import type { Database, Transaction } from '@/lib/db';
import type { StoredCandidate } from '@/lib/games';
import type { ParamReader } from '@/lib/params';
import type { PlayerStatus } from '@/lib/players';
import type { EpochMs } from '@/lib/time';

type Reader = Database | Transaction;

/** The object the invitation and the reminder open: the screen that adds a player. */
export type NewPlayerRef = Readonly<{ kind: 'new_player' }>;

/** The object a pause suggestion opens: the player's page, by his identifier. */
export type PlayerRef = Readonly<{ kind: 'player'; id: string }>;

/**
 * The object a mapping to establish opens: the player's edit screen, where the owner
 * confirms or changes his mapping, by his identifier.
 */
export type PlayerEditRef = Readonly<{ kind: 'player_edit'; id: string }>;

/** The invitation to add a player, while no player is followed in any state (JOU-06). */
export type PlayerInvitationTodoItem = Readonly<{ ref: NewPlayerRef }>;

/**
 * The reminder that the list of players is shorter than the range of D-17: the active
 * players against `players.indicativeMin` and `players.maxActive` (JOU-04).
 */
export type PlayerReminderTodoItem = Readonly<{
  ref: NewPlayerRef;
  activeCount: number;
  indicativeMin: number;
  maxActive: number;
}>;

/**
 * An active or paused player whose statistics mapping is still to establish, with the
 * candidates stored for him, none while no search has found any (JOU-10, STA-03).
 */
export type MappingTodoItem = Readonly<{
  ref: PlayerEditRef;
  displayName: string;
  candidates: readonly StoredCandidate[];
}>;

/**
 * The suggestion to pause an active player after a prolonged absence, with the row
 * version that the decline sends back (JOU-22, CL-IHM-18).
 */
export type PauseSuggestionTodoItem = Readonly<{
  ref: PlayerRef;
  displayName: string;
  rowVersion: number;
}>;

/** An item of the players section. */
export type PlayersTodoItem =
  PlayerInvitationTodoItem | PlayerReminderTodoItem | MappingTodoItem | PauseSuggestionTodoItem;

/** A followed player in any state, with what his pause suggestion is judged on. */
type FollowedPlayer = Readonly<{
  id: string;
  displayName: string;
  status: PlayerStatus;
  rowVersion: number;
  declinedAt: EpochMs | null;
  gamesMissed: number | null;
  lastGamePlayedAt: EpochMs | null;
}>;

const NEW_PLAYER: NewPlayerRef = { kind: 'new_player' };

const instantOrNull = (date: Date | null): EpochMs | null =>
  date === null ? null : toEpochMs(date.getTime());

/**
 * Every followed player, whatever his state, by name then identifier, with his stored
 * count of consecutive team games missed and the start of his last game played, both
 * null until his indicators are stored: one statement (module map 1.2, rule 7).
 */
async function followedPlayersWithAbsence(db: Reader): Promise<readonly FollowedPlayer[]> {
  const rows = await db
    .select({
      id: followedPlayers.id,
      displayName: followedPlayers.displayName,
      status: followedPlayers.status,
      rowVersion: followedPlayers.rowVersion,
      declinedAt: followedPlayers.pauseSuggestionDeclinedAt,
      gamesMissed: playerIndicators.consecutiveTeamGamesMissed,
      lastGamePlayedAt: games.scheduledStartAt,
    })
    .from(followedPlayers)
    .leftJoin(playerIndicators, eq(playerIndicators.playerId, followedPlayers.id))
    .leftJoin(games, eq(games.id, playerIndicators.lastGamePlayedId))
    .orderBy(asc(followedPlayers.displayName), asc(followedPlayers.id));
  return rows.map((row) => ({
    ...row,
    declinedAt: instantOrNull(row.declinedAt),
    lastGamePlayedAt: instantOrNull(row.lastGamePlayedAt),
  }));
}

/** The reminder of JOU-04 while fewer players are active than the indicative minimum, which 0 turns off. */
async function reminderItems(
  db: Reader,
  params: ParamReader,
): Promise<readonly PlayerReminderTodoItem[]> {
  const active = await activeCount(db);
  const indicativeMin = params.get('players.indicativeMin');
  return active < indicativeMin
    ? [
        {
          ref: NEW_PLAYER,
          activeCount: active,
          indicativeMin,
          maxActive: params.get('players.maxActive'),
        },
      ]
    : [];
}

/** The mappings to establish of the active and paused players, as `games.pendingMappings` orders them. */
async function mappingItems(
  db: Reader,
  players: readonly FollowedPlayer[],
): Promise<readonly MappingTodoItem[]> {
  const shown = new Set(
    players.filter((player) => player.status !== 'withdrawn').map((player) => player.id),
  );
  const pending = await pendingMappings(db);
  return pending
    .filter((mapping) => shown.has(mapping.playerId))
    .map((mapping) => ({
      ref: { kind: 'player_edit', id: mapping.playerId },
      displayName: mapping.displayName,
      candidates: mapping.candidates,
    }));
}

/**
 * Whether the pause is suggested to `player` (JOU-22, CL-JOU-15): his state lets it
 * (CL-JOU-05), his stored count of team games missed reaches `threshold`, and he has not
 * declined it, or has played a game that started strictly after his decline.
 */
function isPauseSuggested(player: FollowedPlayer, threshold: number): boolean {
  const { declinedAt, gamesMissed, lastGamePlayedAt } = player;
  const isLongAbsence = gamesMissed !== null && gamesMissed >= threshold;
  const hasNoStandingDecline =
    declinedAt === null || (lastGamePlayedAt !== null && lastGamePlayedAt > declinedAt);
  return isLongAbsence && statusGates(player.status).pauseSuggestion && hasNoStandingDecline;
}

const suggestionItems = (
  players: readonly FollowedPlayer[],
  threshold: number,
): readonly PauseSuggestionTodoItem[] =>
  players
    .filter((player) => isPauseSuggested(player, threshold))
    .map((player) => ({
      ref: { kind: 'player', id: player.id },
      displayName: player.displayName,
      rowVersion: player.rowVersion,
    }));

/**
 * The players section of the to-do list, in the order of IHM-20: with no player followed
 * in any state, the invitation to add one alone (JOU-06); otherwise the reminder while
 * fewer players are active than `players.indicativeMin` (JOU-04), each mapping to
 * establish of an active or paused player with its stored candidates (JOU-10, STA-03),
 * then the pause suggestions (JOU-22), each by name. Reads in a fixed number of
 * statements whatever the number of players, and never changes a state.
 */
export async function playerItems(db: Reader): Promise<readonly PlayersTodoItem[]> {
  const players = await followedPlayersWithAbsence(db);
  if (players.length === 0) {
    return [{ ref: NEW_PLAYER }];
  }
  const params = await getParams(db);
  return [
    ...(await reminderItems(db, params)),
    ...(await mappingItems(db, players)),
    ...suggestionItems(players, params.get('players.prolongedAbsenceGames')),
  ];
}
