// Why the game that an alert sheet expected gives way to another (ALE-23, CL-ALE-20,
// CL-STA-14, CL-STA-17): the reason shown beside the struck-through game, from the entry
// that the sheet holds, the row of its game as it stands, called the old game here, and the
// game that the sheet expects now. The first rule that holds gives it: the status of the
// old game, a game that was played and only gives way to the game of another event, a move
// to another US Eastern day, then what happened inside its day. Nothing is written here.
import 'server-only';

import { eq } from 'drizzle-orm';

import { games } from '@/lib/db';
import { expectedGame } from '@/lib/games';
import { compareIsoDates, gameDay, toEpochMs } from '@/lib/time';

import type { EventExpectedGame } from './produce-expected-game';
import type { AlertSheetExpectedGameRow } from './types';
import type { Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

// The instant just before a game starts, after which that game is still expected.
const JUST_BEFORE_MS = 1;

type StoredReason = NonNullable<AlertSheetExpectedGameRow['supersessionReason']>;

/** A reason that says what happened to the old game itself (ALE-23). */
type GameReason = Exclude<StoredReason, 'reference_date_moved'>;

/**
 * The change of a sheet's expected game (ALE-23): the reason that the superseded entry
 * stores and, for a game that was played and gives way to the game of another event, that
 * event, whose reference date the sheet now follows.
 */
export type ExpectedGameChange =
  Readonly<{ reason: GameReason }> | Readonly<{ reason: 'reference_date_moved'; eventId: number }>;

/**
 * What the reason of a change is read from (ALE-23): the player, the sheet's live `current`
 * entry, with its game and the start it recorded, and what the sheet expects now, with the
 * event that gives it.
 */
export type ExpectedGameComparison = Readonly<{
  playerId: string;
  entry: Pick<AlertSheetExpectedGameRow, 'gameId' | 'scheduledStartAt'>;
  next: Readonly<{ eventId: number; expected: EventExpectedGame }>;
}>;

/** The old game: its row as it stands, with the start that the entry recorded. */
type OldGame = Readonly<{
  id: number;
  status: (typeof games.$inferSelect)['status'];
  recordedStartAt: EpochMs;
  startAt: EpochMs;
  teamIds: readonly (number | null)[];
}>;

/** The old game of `entry`, which a foreign key keeps; an entry without a game or a start is not `current`, a bug of the caller. */
async function oldGameOf(
  tx: Transaction,
  { gameId, scheduledStartAt }: ExpectedGameComparison['entry'],
): Promise<OldGame> {
  if (gameId === null || scheduledStartAt === null) {
    throw new Error('The entry of an expected game that changes holds no game');
  }
  const [row] = await tx.select().from(games).where(eq(games.id, gameId));
  if (row === undefined) {
    throw new Error(`Game ${String(gameId)} of a sheet is missing`);
  }
  return {
    id: row.id,
    status: row.status,
    recordedStartAt: toEpochMs(scheduledStartAt.getTime()),
    startAt: toEpochMs(row.scheduledStartAt.getTime()),
    teamIds: [row.homeTeamId, row.awayTeamId],
  };
}

/** Whether `expected` is the old game. */
function isOldGame(old: OldGame, expected: EventExpectedGame): boolean {
  return expected.state === 'current' && expected.live.game.id === old.id;
}

/**
 * Whether the player's expected game just before the start of the old game is that game
 * (SUI-18, CL-STA-05): it is a game of their team, and it is not final without them. A
 * final game whose lines are not published yet still is.
 */
async function isStillTheirs(tx: Transaction, playerId: string, old: OldGame): Promise<boolean> {
  const live = await expectedGame(tx, playerId, toEpochMs(old.startAt - JUST_BEFORE_MS));
  return live?.game.id === old.id;
}

/**
 * The reason of an old game that kept its US Eastern day and gives way to another game, or
 * to none (ALE-23, CL-ALE-20): final, it was played without the player, since a game they
 * played is settled before; brought forward inside its day, it is no longer expected for
 * that alone while it is still theirs; otherwise nothing happened to it, so it is no longer
 * a game of their team, or another game of that team comes before it. The last comparison
 * gives every other case a reason.
 */
async function reasonInsideDay(
  tx: Transaction,
  old: OldGame,
  { playerId, next: { expected } }: ExpectedGameComparison,
): Promise<GameReason> {
  if (old.status === 'final') {
    return 'player_did_not_play';
  }
  if (old.startAt < old.recordedStartAt) {
    return (await isStillTheirs(tx, playerId, old)) ? 'brought_forward' : 'player_did_not_play';
  }
  if (expected.state === 'unknown' || !old.teamIds.includes(expected.live.teamId)) {
    return 'player_did_not_play';
  }
  return expected.live.game.scheduledStartAt < old.startAt ? 'brought_forward' : 'postponed';
}

/**
 * Why the game of `entry` gives way to what the sheet expects now (ALE-23, CL-ALE-20,
 * CL-STA-14, CL-STA-17), read in `tx`; null when the same game is still expected on the US
 * Eastern day that the entry recorded, whether its start moved inside that day or not: the
 * caller then updates the entry in place, or writes nothing. Otherwise the first that holds:
 *
 * 1. `canceled` or `postponed`, the status of the game's row;
 * 2. `reference_date_moved`, with the event of `next`, for a final game that the player
 *    played, or whose lines are not published yet, when another game or none is expected
 *    now: it was the game of another event of the sheet, and nothing happened to it;
 * 3. `postponed` or `brought_forward`, for a start moved to a later or an earlier day;
 * 4. `brought_forward`, for a start moved earlier inside its day, while the game is still
 *    one of the player's team and is not final without them;
 * 5. `player_did_not_play`, for a game final without the player, one that is no longer a
 *    game of their team, or one that gives way to no known game;
 * 6. `brought_forward` when the game expected now starts before it, `postponed` otherwise.
 *
 * A reference date that a source or the owner moved is not judged here: the operation that
 * knows of the move gives `reference_date_moved` itself and does not call this function.
 */
export async function expectedGameChange(
  tx: Transaction,
  comparison: ExpectedGameComparison,
): Promise<ExpectedGameChange | null> {
  const { playerId, entry, next } = comparison;
  const old = await oldGameOf(tx, entry);
  const isSameGame = isOldGame(old, next.expected);
  const dayMove = compareIsoDates(gameDay(old.startAt), gameDay(old.recordedStartAt));
  if (isSameGame && dayMove === 0) {
    return null;
  }
  if (old.status === 'canceled' || old.status === 'postponed') {
    return { reason: old.status };
  }
  if (!isSameGame && old.status === 'final' && (await isStillTheirs(tx, playerId, old))) {
    return { reason: 'reference_date_moved', eventId: next.eventId };
  }
  if (dayMove !== 0) {
    return { reason: dayMove > 0 ? 'postponed' : 'brought_forward' };
  }
  return { reason: await reasonInsideDay(tx, old, comparison) };
}
