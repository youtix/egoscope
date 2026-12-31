// The expected game of an event placed on a sheet, and what the sheet records of it
// (ALE-15, ALE-23, SUI-03, CL-ALE-02, CL-ALE-13, CL-ALE-18, CL-ALE-20): a detected event's
// expected game is the first game of his team after its reference instant, with the game
// of that US day whose tip-off the instant follows; a calendar-derived event's is its
// derived game; with none, the reason that no game is expected, the stats source's open
// incident first. The entry copies its game's start and time-TBD flag from the game's row
// when it is recorded, and the known context of the expected game reads that row again.
import 'server-only';

import { and, desc, eq, lte, ne, or } from 'drizzle-orm';

import { games } from '@/lib/db';
import { expectedGame, expectedGameUnknown, teamRecords } from '@/lib/games';
import { listOpen } from '@/lib/incidents';
import { gameDay, gameDayStart, now, toEpochMs, toIsoDate } from '@/lib/time';

import type { AlertSheetExpectedGameRow, NewAlertSheetExpectedGameRow } from './types';
import type { Transaction } from '@/lib/db';
import type { ReadRefusal, StoredGame } from '@/lib/games';
import type { Result } from '@/lib/result';
import type {
  ExpectedGame,
  ExpectedGameFacts,
  NoGameScheduled,
  NoNextGameReason,
} from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/** Why a sheet's expected game is unknown, as its entry stores it (ALE-15, STA-26). */
export type UnknownReason = NonNullable<AlertSheetExpectedGameRow['unknownReason']>;

/**
 * The reason an unknown entry records for each answer "no game scheduled" (STA-26,
 * CL-ALE-18): its own, except that a player whose team is eliminated is in his off-season.
 */
function unknownReasonOfAnswer(reason: NoNextGameReason): UnknownReason {
  return reason === 'team_eliminated' ? 'offseason' : reason;
}
// The instant just before a US day starts, after which its games are expected.
const JUST_BEFORE_MS = 1;

/** The event whose expected game is read: a detected event's reference instant, or a calendar-derived event's derived game. */
export type ExpectedGameSubject =
  | Readonly<{ origin: 'detected'; playerId: string; referenceAt: EpochMs }>
  | Readonly<{ origin: 'calendar'; playerId: string; derivedGameId: number }>;

/** An event's expected game: his team game with the game its reference instant follows, or the reason none is known. */
export type EventExpectedGame =
  | Readonly<{ state: 'current'; live: ExpectedGame<StoredGame>; passedGameId: number | null }>
  | Readonly<{ state: 'unknown'; unknownReason: UnknownReason }>;

/**
 * The reason an unknown entry records (ALE-15, STA-26, CL-ALE-18): the open "Stats source
 * unavailable" incident first; otherwise the reason of the answer "no game scheduled", an
 * eliminated team giving the off-season; a day whose schedule is not read gives "schedule
 * not published". A player that does not exist is a bug, and throws.
 */
export function unknownReasonOf(
  read: Result<NoGameScheduled, ReadRefusal>,
  isStatsSourceUnavailable: boolean,
): UnknownReason {
  if (!read.ok && read.error.kind === 'player_not_found') {
    throw new Error('The player of an event placed on a sheet does not exist');
  }
  if (isStatsSourceUnavailable) {
    return 'stats_source_unavailable';
  }
  return read.ok ? unknownReasonOfAnswer(read.value.reason) : 'schedule_not_published';
}

/**
 * The game of his team `teamId` on the US date of `referenceAt` whose tip-off that instant
 * follows, the latest of them, null with none (ALE-15, CL-ALE-02): a postponed or canceled
 * game, or one whose time is to be determined, has no tip-off to follow.
 */
async function passedGameOf(
  tx: Transaction,
  teamId: number,
  referenceAt: EpochMs,
): Promise<number | null> {
  const ofTeam = or(eq(games.homeTeamId, teamId), eq(games.awayTeamId, teamId));
  const tippedOff = and(
    lte(games.scheduledStartAt, new Date(referenceAt)),
    eq(games.isStartTimeTbd, false),
    ne(games.status, 'postponed'),
    ne(games.status, 'canceled'),
  );
  const day = gameDay(referenceAt);
  const [passed] = await tx
    .select({ id: games.id })
    .from(games)
    .where(and(eq(games.gameDayOn, day), ofTeam, tippedOff))
    .orderBy(desc(games.scheduledStartAt), desc(games.id))
    .limit(1);
  return passed?.id ?? null;
}

/** The row of the game `gameId`, which a foreign key keeps. */
async function gameRowOf(tx: Transaction, gameId: number) {
  const [row] = await tx.select().from(games).where(eq(games.id, gameId));
  if (row === undefined) {
    throw new Error(`Game ${String(gameId)} of a sheet is missing`);
  }
  return row;
}

/**
 * A calendar-derived event's expected game: his team game that is its derived game
 * (CL-ALE-13), the first after the start of its US day. A derived game that is not his
 * expected game is a bug of the derivation, and throws.
 */
async function derivedGameOf(
  tx: Transaction,
  playerId: string,
  derivedGameId: number,
): Promise<ExpectedGame<StoredGame>> {
  const derived = await gameRowOf(tx, derivedGameId);
  const dayStart = gameDayStart(toIsoDate(derived.gameDayOn));
  const live = await expectedGame(tx, playerId, toEpochMs(dayStart - JUST_BEFORE_MS));
  if (live?.game.id !== derivedGameId) {
    throw new Error(`The derived game ${String(derivedGameId)} is not his expected game`);
  }
  return live;
}

/**
 * The expected game of `subject`, read in `tx` (ALE-15, SUI-03, CL-ALE-02, CL-ALE-13,
 * CL-ALE-18): a detected event's is the first game of his team strictly after its
 * reference instant, with the game of that US date whose tip-off the instant follows; a
 * calendar-derived event's is its derived game, which no instant follows; with none, the
 * reason unknownReasonOf gives, read at the current instant.
 */
export async function eventExpectedGame(
  tx: Transaction,
  subject: ExpectedGameSubject,
): Promise<EventExpectedGame> {
  const live =
    subject.origin === 'detected'
      ? await expectedGame(tx, subject.playerId, subject.referenceAt)
      : await derivedGameOf(tx, subject.playerId, subject.derivedGameId);
  if (live !== null) {
    const passedGameId =
      subject.origin === 'detected'
        ? await passedGameOf(tx, live.teamId, subject.referenceAt)
        : null;
    return { state: 'current', live, passedGameId };
  }
  const read = await expectedGameUnknown(tx, subject.playerId, now());
  const incidents = await listOpen(tx);
  const isUnavailable = incidents.some((incident) => incident.kind === 'stats_source_unavailable');
  return { state: 'unknown', unknownReason: unknownReasonOf(read, isUnavailable) };
}

/** The two teams of a team game, which a placeholder lacks: a bug, as for teamGameOf (CL-STA-14). */
function teamsOf(row: typeof games.$inferSelect): Readonly<{ home: number; away: number }> {
  if (row.homeTeamId === null || row.awayTeamId === null) {
    throw new Error(
      `Game ${String(row.id)} is a team game although a team is still to be determined`,
    );
  }
  return { home: row.homeTeamId, away: row.awayTeamId };
}

/**
 * The expected-game entry that a sheet records at `recordedAt` (ALE-15, CL-ALE-02,
 * CL-ALE-18, CL-ALE-20): its game with the start and the time-TBD flag of the game's row,
 * the opponent and the side his team plays on, and the game his reference instant
 * follows; or unknown with its reason, without a start.
 */
export async function expectedGameEntry(
  tx: Transaction,
  {
    alertSheetId,
    expected,
    recordedAt,
  }: Readonly<{
    alertSheetId: number;
    expected: EventExpectedGame;
    recordedAt: Date;
  }>,
): Promise<NewAlertSheetExpectedGameRow> {
  if (expected.state === 'unknown') {
    const { unknownReason } = expected;
    return { alertSheetId, state: 'unknown', unknownReason, recordedAt, isStartTimeTbd: false };
  }
  const row = await gameRowOf(tx, expected.live.game.id);
  const { home, away } = teamsOf(row);
  const isHome = expected.live.teamId === home;
  return {
    alertSheetId,
    state: 'current',
    gameId: row.id,
    scheduledStartAt: row.scheduledStartAt,
    isStartTimeTbd: row.isStartTimeTbd,
    opponentTeamId: isHome ? away : home,
    isHome,
    passedGameId: expected.passedGameId,
    recordedAt,
  };
}

/**
 * The facts of a sheet's current expected game that its known context reads (ALE-15,
 * ALE-16, D-19, SEN-14, SEN-15), from its entry's game and side and the game's row: its
 * phase, its teams, his team, whether it is an elimination game, and the records of the
 * teams in its season and the one before, the game itself left out.
 */
export async function expectedGameFacts(
  tx: Transaction,
  entry: Readonly<{ gameId: number; isHome: boolean }>,
): Promise<ExpectedGameFacts> {
  const row = await gameRowOf(tx, entry.gameId);
  const { home, away } = teamsOf(row);
  return {
    game: { phase: row.phase, homeTeamId: home, awayTeamId: away },
    teamId: entry.isHome ? home : away,
    isEliminationGame: row.isEliminationGame,
    teamRecords: await teamRecords(tx, row.season, row.id),
  };
}
