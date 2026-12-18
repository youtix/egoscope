// The reads that every composer of a message shares (TEL-02, TEL-06, DSN-35, notifications
// domain model §5): the games a message names with their opponent, the events it designates
// by type and source or by derived game, and the names of their types, an intimate-subject
// type never named. Stored rows of other modules are read through `@/lib/db`; nothing here
// writes.

import { and, eq, inArray } from 'drizzle-orm';

import {
  articleAttachments,
  articles,
  events,
  eventTypes,
  followedPlayers,
  games,
  teams,
} from '@/lib/db';
import { gameDay, toEpochMs } from '@/lib/time';

import type { EventDesignation, MessageGame, TemplateData } from './templates/data';
import type { NotificationMessageFactRow, NotificationMessageRow } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { EpochMs, TipOff } from '@/lib/time';

/** A fact of a message, one row of `notification_message_facts` (TEL-02). */
export type FactRow = NotificationMessageFactRow;

/** A connection or the caller's transaction, to read through. */
export type Reader = Database | Transaction;

/**
 * Why a message cannot be composed now: it no longer exists, its fact is gone, the
 * deployment gives no address for its links, an alert's profile values are not in its sheet
 * yet (TEL-11, CL-TEL-13), or a pass digest whose task has no name to show.
 */
export type ComposeRefusal =
  | 'message_not_found'
  | 'fact_not_found'
  | 'app_base_url_missing'
  | 'profile_pending'
  | 'task_name_unavailable';

/**
 * Whether a fact of the message still holds, and whether its game has started, which the
 * send checks before it sends (TEL-23, CL-TEL-12).
 */
export type FactState = Readonly<{ factId: number; holds: boolean; hasGameStarted: boolean }>;

/**
 * A message's data, which the templates write, the absolute address of the screen it opens,
 * which its line in a digest links to (TEL-07, TEL-19), and the state of each of its facts.
 */
export type Composition = Readonly<{
  data: TemplateData;
  url: string;
  facts: readonly FactState[];
}>;

/** What a composer gives: the composition, or why there is none. */
export type ComposeOutcome = Result<Composition, ComposeRefusal>;

/** What every composer reads from: the message, its facts and events, the instant and the zone. */
export type ComposeContext = Readonly<{
  db: Reader;
  now: EpochMs;
  zone: string;
  message: NotificationMessageRow;
  facts: readonly NotificationMessageFactRow[];
  // the events that the message's rows hold, the only ones its text may name (§1.5)
  eventIds: readonly number[];
  // the absolute address of a screen of the app (TEL-07)
  url: (path: string) => string;
}>;

/** An instant of a timestamp column. */
export const instant = (date: Date): EpochMs => toEpochMs(date.getTime());

/** `value`, which the database's checks and foreign keys keep for a fact: its absence is a bug. */
export function present<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) {
    throw new Error(`The ${what} of a message fact is missing.`);
  }
  return value;
}

/** Whether a game that starts at `startAt` has started at `now`: at its start or after (TEL-23). */
export const hasStarted = (startAt: EpochMs | null | undefined, now: EpochMs): boolean =>
  startAt !== null && startAt !== undefined && startAt <= now;

/** The state of a fact. */
export const factState = (
  fact: FactRow,
  doesHold: boolean,
  hasGameStarted: boolean,
): FactState => ({ factId: fact.id, holds: doesHold, hasGameStarted });

/** A game as a message names it, its US date that of its start (CL-IHM-07). */
export function messageGame(
  game: TipOff & Readonly<{ gameId: number }>,
  opponentName: string,
  isHome: boolean | null,
): MessageGame {
  return {
    gameId: game.gameId,
    scheduledStartAt: game.scheduledStartAt,
    isStartTimeTbd: game.isStartTimeTbd,
    usDate: gameDay(game.scheduledStartAt),
    opponentName,
    isHome,
  };
}

/** The names of the teams `teamIds`, by identifier. */
export async function teamNames(
  db: Reader,
  teamIds: readonly number[],
): Promise<ReadonlyMap<number, string>> {
  if (teamIds.length === 0) {
    return new Map();
  }
  const rows = await db
    .select({ id: teams.id, name: teams.name })
    .from(teams)
    .where(inArray(teams.id, [...teamIds]));
  return new Map(rows.map((row) => [row.id, row.name]));
}

/** A player's name and the name of his current team, null without one (STA-26). */
export async function playerOf(
  db: Reader,
  playerId: string,
): Promise<Readonly<{ name: string; teamId: number | null; teamName: string | null }>> {
  const [row] = await db
    .select({ name: followedPlayers.displayName, teamId: followedPlayers.currentTeamId })
    .from(followedPlayers)
    .where(eq(followedPlayers.id, playerId));
  if (row === undefined) {
    throw new Error(`The followed player ${playerId} of a message is missing.`);
  }
  const names = await teamNames(db, row.teamId === null ? [] : [row.teamId]);
  return { ...row, teamName: row.teamId === null ? null : (names.get(row.teamId) ?? null) };
}

/**
 * The game `gameId` as a message names it for the player `playerId`: its opponent is the team
 * that is not his current one, and it is at home when his team receives (CL-SUI-13).
 */
export async function messageGameOf(
  db: Reader,
  gameId: number,
  playerId: string,
): Promise<MessageGame> {
  const [game] = await db.select().from(games).where(eq(games.id, gameId));
  if (game === undefined) {
    throw new Error(`The game ${String(gameId)} of a message is missing.`);
  }
  const { teamId } = await playerOf(db, playerId);
  const isHome = teamId === game.homeTeamId;
  const opponentId = isHome ? game.awayTeamId : game.homeTeamId;
  if (opponentId === null) {
    throw new Error(`The game ${String(gameId)} of a message has no opponent.`);
  }
  const names = await teamNames(db, [opponentId]);
  const tipOff = {
    gameId,
    scheduledStartAt: instant(game.scheduledStartAt),
    isStartTimeTbd: game.isStartTimeTbd,
  };
  return messageGame(tipOff, names.get(opponentId) ?? '', isHome);
}

/**
 * The names a message may write of the types `typeIds`: a type whose sheet carries the
 * intimate-subject mark has none, and the message writes "sensitive event" (DSN-35,
 * CA-DSN-19, TEL-06); its sheet in the app still shows its name.
 */
export async function typeNames(
  db: Reader,
  typeIds: readonly string[],
): Promise<ReadonlyMap<string, string | null>> {
  if (typeIds.length === 0) {
    return new Map();
  }
  const rows = await db
    .select({ id: eventTypes.id, name: eventTypes.name, intimate: eventTypes.isIntimateSubject })
    .from(eventTypes)
    .where(inArray(eventTypes.id, [...typeIds]));
  return new Map(rows.map((row) => [row.id, row.intimate ? null : row.name]));
}

/** The rows of the events `eventIds` with their reference article, if any. */
async function eventRows(db: Reader, eventIds: readonly number[]) {
  return db
    .select({
      id: events.id,
      playerId: events.playerId,
      origin: events.origin,
      eventTypeId: events.eventTypeId,
      derivedGameId: events.derivedGameId,
      outletName: articles.outletName,
      publishedAt: articles.retainedPublishedAt,
      precision: articles.retainedPublishedAtPrecision,
    })
    .from(events)
    .leftJoin(
      articleAttachments,
      and(
        eq(articleAttachments.playerEventId, events.id),
        eq(articleAttachments.isReference, true),
      ),
    )
    .leftJoin(articles, eq(articles.id, articleAttachments.articleId))
    .where(inArray(events.id, [...eventIds]));
}

type EventRow = Awaited<ReturnType<typeof eventRows>>[number];

/** The designation of one event: its type and reference source, or its type and derived game. */
async function designationOf(
  db: Reader,
  row: EventRow,
  names: ReadonlyMap<string, string | null>,
): Promise<EventDesignation | null> {
  const typeName = names.get(row.eventTypeId) ?? null;
  if (row.origin === 'calendar' && row.derivedGameId !== null) {
    const game = await messageGameOf(db, row.derivedGameId, row.playerId);
    return { origin: 'calendar', typeName, game };
  }
  if (row.outletName === null || row.publishedAt === null || row.precision === null) {
    return null;
  }
  return {
    origin: 'detected',
    typeName,
    source: {
      outletName: row.outletName,
      publishedAt: instant(row.publishedAt),
      precision: row.precision,
    },
  };
}

/**
 * How a message designates each of the events `eventIds`: a detected event by its type and
 * reference source, a calendar-derived one by its type and derived game, never by its
 * description or an article's title (TEL-06, DSN-31, CL-TEL-21); an intimate-subject type
 * unnamed (DSN-35). An event without a reference source, such as a historical one, has none.
 */
export async function designations(
  db: Reader,
  eventIds: readonly number[],
): Promise<ReadonlyMap<number, EventDesignation>> {
  if (eventIds.length === 0) {
    return new Map();
  }
  const rows = await eventRows(db, eventIds);
  const names = await typeNames(db, [...new Set(rows.map((row) => row.eventTypeId))]);
  const designated = new Map<number, EventDesignation>();
  for (const row of rows) {
    const designation = await designationOf(db, row, names);
    if (designation !== null) {
      designated.set(row.id, designation);
    }
  }
  return designated;
}
