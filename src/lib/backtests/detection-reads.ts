// The reads of the detected events attached to backtest requests (Lot 2: BKT-14, BKT-18,
// CL-BKT-23, CL-BKT-24), beside detection.ts for the size limits: each attached event with
// its expected game and its timing, the urgent deadline that the upcoming ones give a
// request to do, and the to-do list in the order of urgency. Everything is derived at each
// read from the events' dismissals and the stored games, never stored, so that a dismissal,
// a reinstatement or a withdrawal changes it at once (BKT-14, DET-46).
import 'server-only';

import { and, eq, ne, sql } from 'drizzle-orm';

import { backtestRequestEvents, backtestRequests, events, eventTypes } from '@/lib/db';
import { expectedGames, expectedGameUnknown } from '@/lib/games';
import { isLotActive } from '@/lib/navigation';
import { measuredGameTiming, orderAttachedEvents, urgentEvent } from '@/lib/stats-engine';
import { toEpochMs } from '@/lib/time';

import {
  instant,
  NO_URGENT_DEADLINES,
  rankedTodo,
  ranksOf,
  requestRows,
  summarize,
} from './request-reads';

import type { Reader, RequestSummary, UrgentDeadline, UrgentDeadlines } from './request-reads';
import type { ReadRefusal, StoredGame } from '@/lib/games';
import type {
  AttachedEventGame,
  ExpectedGame,
  MeasuredGameTiming,
  NoGameScheduled,
} from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

// The lot whose detections attach events to requests (BKT-03, ADR 0001).
const DETECTION_LOT = 2;

/**
 * Whether this build routes the detected events and attaches them to requests (BKT-03,
 * BKT-18, CL-IHM-16): in Lot 2 only, so that nothing of it reads or writes in Lot 1.
 */
export const isDetectionActive = (): boolean => isLotActive(DETECTION_LOT);

/** A detected event as the urgency reads it: its identifier, its reference instant, its status. */
export type AttachedRow = Readonly<{
  playerEventId: number;
  referenceAt: Date;
  detectedStatus: 'detected' | 'dismissed';
}>;

/** The columns of an `AttachedRow`, which a detected event always holds (events_detected_check). */
export const ATTACHED_EVENT_COLUMNS = {
  playerEventId: events.id,
  referenceAt: sql<Date>`${events.referenceAt}`.mapWith(events.referenceAt),
  detectedStatus: sql<AttachedRow['detectedStatus']>`${events.detectedStatus}`,
};

/**
 * An attached event with its case's expected game, the deadline game of CL-BKT-23 for it,
 * null while none is known, as the urgency reads it.
 */
type EventWithGame<T extends AttachedRow> = T &
  AttachedEventGame &
  Readonly<{ expectedGame: UrgentDeadline | null }>;

/**
 * The deadline game that an expected game gives (BKT-16, CL-BKT-23): its start, the deemed
 * start while its time is to be determined, its phase, its opponent and his team's venue.
 * An expected game has both its teams set (CL-STA-14): one without is a bug.
 */
function deadlineGameOf({ game, teamId }: ExpectedGame<StoredGame>): UrgentDeadline {
  const isHome = game.homeTeamId === teamId;
  const opponentTeamId = isHome ? game.awayTeamId : game.homeTeamId;
  if (opponentTeamId === null) {
    throw new Error(`deadlineGameOf: the expected game ${String(game.id)} has no opponent set`);
  }
  return {
    kind: 'game',
    gameId: game.id,
    phase: game.phase,
    scheduledStartAt: game.scheduledStartAt,
    isStartTimeTbd: game.isStartTimeTbd,
    gameDayOn: game.gameDayOn,
    opponentTeamId,
    venue: isHome ? 'home' : 'away',
  };
}

/**
 * What gives each of the detected events `rows` of one player the expected game after its
 * reference instant (SUI-03, SUI-18, CL-BKT-23) and whether it is dismissed (BKT-14): one
 * expectedGames read for all of them, three statements whatever their number.
 */
export async function expectedGameReader(
  db: Reader,
  playerId: string,
  rows: readonly AttachedRow[],
): Promise<<T extends AttachedRow>(row: T) => EventWithGame<T>> {
  const found = await expectedGames(
    db,
    playerId,
    rows.map((row) => instant(row.referenceAt)),
  );
  return (row) => {
    const expected = found.get(instant(row.referenceAt)) ?? null;
    return {
      ...row,
      isDismissed: row.detectedStatus === 'dismissed',
      expectedGame: expected === null ? null : deadlineGameOf(expected),
    };
  };
}

/**
 * The urgent deadline of each urgent request to do at `at`, by request identifier (BKT-14,
 * BKT-18, CL-BKT-23, CL-BKT-24): the earliest expected game of its attached events that are
 * neither dismissed nor withdrawn and whose game is upcoming, a game whose time is to be
 * determined counting from its deemed start; a request with none is not urgent. One
 * statement for the attached events of every request to do, then three for each player who
 * has one; none in Lot 1, where no request is urgent (CL-IHM-16).
 */
export async function urgentDeadlines(db: Reader, at: EpochMs): Promise<UrgentDeadlines> {
  if (!isDetectionActive()) {
    return NO_URGENT_DEADLINES;
  }
  const rows = await db
    .select({
      ...ATTACHED_EVENT_COLUMNS,
      requestId: backtestRequestEvents.backtestRequestId,
      playerId: events.playerId,
    })
    .from(backtestRequestEvents)
    .innerJoin(backtestRequests, eq(backtestRequests.id, backtestRequestEvents.backtestRequestId))
    .innerJoin(events, eq(events.id, backtestRequestEvents.playerEventId))
    .where(eq(backtestRequests.status, 'to_do'));
  const deadlines = new Map<number, UrgentDeadline>();
  const byPlayer = Map.groupBy(rows, (row) => row.playerId);
  for (const [playerId, ofPlayer] of byPlayer) {
    const withGame = await expectedGameReader(db, playerId, ofPlayer);
    const withGames = ofPlayer.map((row) => withGame(row));
    const byRequest = Map.groupBy(withGames, (row) => row.requestId);
    for (const [requestId, ofRequest] of byRequest) {
      const urgent = urgentEvent(ofRequest, at);
      if (urgent !== undefined) {
        deadlines.set(requestId, urgent.expectedGame);
      }
    }
  }
  return deadlines;
}

const NO_TYPES: ReadonlySet<string> = new Set();

/**
 * The types of the detected events attached to the request that are neither dismissed
 * nor withdrawn, a withdrawn one having no link left (BKT-14, CL-BKT-08 step 1), in one
 * statement; none in Lot 1, where no event is attached, and no statement.
 */
export async function attachedEventTypes(
  db: Reader,
  requestId: number,
): Promise<ReadonlySet<string>> {
  if (!isDetectionActive()) {
    return NO_TYPES;
  }
  const rows = await db
    .selectDistinct({ eventTypeId: events.eventTypeId })
    .from(backtestRequestEvents)
    .innerJoin(events, eq(events.id, backtestRequestEvents.playerEventId))
    .where(
      and(
        eq(backtestRequestEvents.backtestRequestId, requestId),
        ne(events.detectedStatus, 'dismissed'),
      ),
    );
  return new Set(rows.map((row) => row.eventTypeId));
}

/** A request to do as the Lot 2 to-do list shows it: its summary and whether it is urgent. */
export type RankedTodoRequest = RequestSummary & Readonly<{ isUrgent: boolean }>;

/**
 * The requests to do in the order of the to-do list at `at` (BKT-17, BKT-18, H-BKT-04,
 * CL-BKT-23): the urgent ones first, from the nearest deadline to the farthest, those of
 * one deadline oldest first, then the others oldest first; each as `requestsToDo` shows it,
 * its deadline the urgent one while it is urgent, and whether it is. In Lot 1 no request is
 * urgent and no attached event is read: the requests of `requestsToDo`, oldest first.
 */
export async function rankedTodoRequests(
  db: Reader,
  at: EpochMs,
): Promise<readonly RankedTodoRequest[]> {
  const urgent = await urgentDeadlines(db, at);
  const rows = rankedTodo(await requestRows(db, 'to_do'), urgent);
  const summaries = await summarize(db, rows, { ranks: ranksOf(rows), at, urgent });
  return summaries.map((summary) => ({ ...summary, isUrgent: urgent.has(summary.id) }));
}

/** The expected game of an attached event (CL-BKT-23), with the mark "time TBD" (CL-BKT-24). */
export type AttachedGame = Readonly<{
  kind: 'game';
  gameId: number;
  scheduledStartAt: EpochMs;
  isStartTimeTbd: boolean;
}>;

/** A detected event attached to a request, as the request's screen shows it (BKT-18). */
export type AttachedEvent = Readonly<{
  id: number;
  description: string;
  eventType: Readonly<{ id: string; name: string }>;
  referenceAt: EpochMs;
  /**
   * Its expected game, the deadline game of CL-BKT-23 for it; while none is known, the
   * answer "no game scheduled" of STA-26 at the read instant with its reason, or the refusal
   * of the games read when the season of that day is not read (STA-48).
   */
  expectedGame: AttachedGame | NoGameScheduled | ReadRefusal;
  /** Whether its measured game is upcoming or played; null while no expected game is known. */
  timing: MeasuredGameTiming | null;
  isDismissed: boolean;
}>;

/** The attached events of a request and whether they make it urgent (BKT-18). */
export type AttachedEvents = Readonly<{ isUrgent: boolean; events: readonly AttachedEvent[] }>;

/** A request with no attached event, or any request in Lot 1, where none is attached. */
const NO_ATTACHED_EVENTS: AttachedEvents = { isUrgent: false, events: [] };

type AttachedEventRow = AttachedRow &
  Readonly<{ description: string; eventTypeId: string; typeName: string }>;

/** What the screen shows of an attached event, given its expected game or what replaces it. */
function viewOf(
  event: EventWithGame<AttachedEventRow>,
  expectedGame: AttachedEvent['expectedGame'],
  timing: MeasuredGameTiming | null,
): AttachedEvent {
  return {
    id: event.playerEventId,
    description: event.description,
    eventType: { id: event.eventTypeId, name: event.typeName },
    referenceAt: instant(event.referenceAt),
    expectedGame,
    timing,
    isDismissed: event.isDismissed,
  };
}

/** The event as the screen shows it when its expected game is known, with its timing at `at`. */
function withKnownGame(
  event: EventWithGame<AttachedEventRow>,
  at: EpochMs,
): readonly AttachedEvent[] {
  if (event.expectedGame === null) {
    return [];
  }
  const { gameId, scheduledStartAt, isStartTimeTbd } = event.expectedGame;
  const game: AttachedGame = {
    kind: 'game',
    gameId,
    scheduledStartAt: toEpochMs(scheduledStartAt),
    isStartTimeTbd,
  };
  return [viewOf(event, game, measuredGameTiming(event.expectedGame, at))];
}

/**
 * The events whose expected game is not known, each with the answer "no game scheduled" of
 * STA-26 at `at` (CL-BKT-23), read once for all of them and not at all when there is none.
 */
async function withoutGame(
  db: Reader,
  { playerId, at }: Readonly<{ playerId: string; at: EpochMs }>,
  unknown: readonly EventWithGame<AttachedEventRow>[],
): Promise<readonly AttachedEvent[]> {
  if (unknown.length === 0) {
    return [];
  }
  const answer = await expectedGameUnknown(db, playerId, at);
  const noGame = answer.ok ? answer.value : answer.error;
  return unknown.map((event) => viewOf(event, noGame, null));
}

/**
 * The detected events attached to the request `requestId` at `at` (BKT-14, BKT-18,
 * CL-BKT-23, CL-BKT-24), a withdrawn one having no link left: each with its type, its
 * reference instant, its expected game with the mark "time TBD" or the answer "no game
 * scheduled" with its reason, the timing of its measured game, and whether it is dismissed;
 * by the start of the expected game, earliest first, the deemed start for a time to be
 * determined, the events without a known game after the others, then by identifier. Whether
 * they make the request urgent follows the rule of the to-do list (`urgentDeadlines`): a
 * request to do one of whose events, not dismissed, has its game upcoming. One statement for
 * the events, three for their games, and the statements of one "no game scheduled" answer
 * when an event has no known game, whatever their number; none in Lot 1, where no event is
 * attached (CL-IHM-16).
 */
export async function attachedEvents(
  db: Reader,
  requestId: number,
  at: EpochMs,
): Promise<AttachedEvents> {
  if (!isDetectionActive()) {
    return NO_ATTACHED_EVENTS;
  }
  const rows = await db
    .select({
      ...ATTACHED_EVENT_COLUMNS,
      description: events.description,
      eventTypeId: events.eventTypeId,
      typeName: eventTypes.name,
      playerId: events.playerId,
      requestStatus: backtestRequests.status,
    })
    .from(backtestRequestEvents)
    .innerJoin(backtestRequests, eq(backtestRequests.id, backtestRequestEvents.backtestRequestId))
    .innerJoin(events, eq(events.id, backtestRequestEvents.playerEventId))
    .innerJoin(eventTypes, eq(eventTypes.id, events.eventTypeId))
    .where(eq(backtestRequestEvents.backtestRequestId, requestId));
  const [first] = rows;
  if (first === undefined) {
    return NO_ATTACHED_EVENTS;
  }
  const withGame = await expectedGameReader(db, first.playerId, rows);
  const ordered = orderAttachedEvents(rows.map((row) => withGame(row)));
  // The order puts the events without a known game after the others.
  const known = ordered.flatMap((event) => withKnownGame(event, at));
  const unknown = ordered.filter((event) => event.expectedGame === null);
  return {
    isUrgent: first.requestStatus === 'to_do' && urgentEvent(ordered, at) !== undefined,
    events: [...known, ...(await withoutGame(db, { playerId: first.playerId, at }, unknown))],
  };
}
