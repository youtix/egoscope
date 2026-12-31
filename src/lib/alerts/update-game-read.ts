// The game that an alert sheet expects now, read from its events that remain (ALE-23,
// CL-ALE-02, CL-ALE-13, CL-SUI-14): the earliest expected game among the events that are
// not dismissed and whose case still awaits its game. A detected event's is read from its
// reference instant; a calendar-derived event's is its derived game and never another.
// Nothing here writes or locks: the recomputation of a sheet's expected game, its
// membership and an erasure all start from this read.
import 'server-only';

import { asc, eq, inArray } from 'drizzle-orm';

import { alertSheetEvents, events, games } from '@/lib/db';
import { expectedGame } from '@/lib/games';
import { gameDayStart, toEpochMs, toIsoDate } from '@/lib/time';

import { closingEventsOf } from './close';
import { eventExpectedGame } from './produce-expected-game';
import { instant } from './sheet-values';

import type { EventExpectedGame } from './produce-expected-game';
import type { Transaction } from '@/lib/db';

/** The event that gives a sheet its game, by its event's identifier, with that event's expected game. */
export type SheetExpectedGame = Readonly<{ eventId: number; expected: EventExpectedGame }>;

// The instant just before a US day starts, after which its games are expected.
const JUST_BEFORE_MS = 1;
// Where an unknown game stands among the candidates: after every known start.
const AFTER_EVERY_START = Number.MAX_SAFE_INTEGER;

/**
 * The events of the sheet that count, in the order they were placed on it, each with what
 * its expected game is read from: not dismissed, and with a case still awaiting its game
 * or no case yet (data model §2.3).
 */
async function awaitingEventsOf(tx: Transaction, sheetId: number) {
  const placed = await closingEventsOf(tx, sheetId);
  const awaiting = placed.filter(
    (row) => !row.isDismissed && (row.caseStatus ?? 'awaiting_game') === 'awaiting_game',
  );
  return tx
    .select({
      eventId: events.id,
      playerId: events.playerId,
      referenceAt: events.referenceAt,
      derivedGame: { id: games.id, day: games.gameDayOn },
    })
    .from(alertSheetEvents)
    .innerJoin(events, eq(events.id, alertSheetEvents.playerEventId))
    .leftJoin(games, eq(games.id, events.derivedGameId))
    .where(
      inArray(
        events.id,
        awaiting.map(({ eventId }) => eventId),
      ),
    )
    .orderBy(asc(alertSheetEvents.id));
}

type AwaitingEvent = Awaited<ReturnType<typeof awaitingEventsOf>>[number];

/**
 * A calendar-derived event's candidate: its derived game, on whatever US day its row now
 * stands, while that game is still the player's expected game; none once it is postponed,
 * canceled, or played without the player (CL-ALE-13, CL-SUI-14).
 */
async function derivedCandidateOf(
  tx: Transaction,
  playerId: string,
  derivedGame: NonNullable<AwaitingEvent['derivedGame']>,
): Promise<EventExpectedGame | null> {
  const dayStart = gameDayStart(toIsoDate(derivedGame.day));
  const live = await expectedGame(tx, playerId, toEpochMs(dayStart - JUST_BEFORE_MS));
  return live?.game.id === derivedGame.id ? { state: 'current', live, passedGameId: null } : null;
}

/** The expected game that the event gives its sheet, or none (CL-ALE-02, CL-ALE-13). */
async function candidateOf(
  tx: Transaction,
  { playerId, referenceAt, derivedGame }: AwaitingEvent,
): Promise<EventExpectedGame | null> {
  if (derivedGame !== null) {
    return derivedCandidateOf(tx, playerId, derivedGame);
  }
  return referenceAt === null
    ? null
    : eventExpectedGame(tx, {
        origin: 'detected',
        playerId,
        referenceAt: instant(referenceAt),
      });
}

/** The scheduled start of the candidate's game, the deemed one of a time to be determined (STA-31). */
const startOf = ({ expected }: SheetExpectedGame): number =>
  expected.state === 'current' ? expected.live.game.scheduledStartAt : AFTER_EVERY_START;

/**
 * The event that gives the sheet `sheetId` its game, with that event's expected game, read
 * in `tx` (ALE-23, CL-ALE-02, CL-ALE-13, CL-SUI-14). Among the events that are not
 * dismissed and whose case still awaits its game, an event without a case included, the
 * known game with the earliest scheduled start wins (CL-STA-14), over any unknown one;
 * with no known game, the answer is the unknown one with its reason. Between events that
 * expect the same start, the one first placed on the sheet answers, so that the passed
 * game does not change from one run to the next. A calendar-derived event whose derived
 * game no longer qualifies gives no candidate. Null when no event gives one, as for an
 * unknown sheet: the caller then keeps the entry as it is. The sheet's status is not read.
 * Writes and locks nothing: a caller that writes from the answer holds the player's row.
 */
export async function expectedGameFromEvents(
  tx: Transaction,
  sheetId: number,
): Promise<SheetExpectedGame | null> {
  const candidates: SheetExpectedGame[] = [];
  const awaiting = await awaitingEventsOf(tx, sheetId);
  for (const event of awaiting) {
    const expected = await candidateOf(tx, event);
    if (expected !== null) {
      candidates.push({ eventId: event.eventId, expected });
    }
  }
  // The sort is stable, so events that expect the same start keep the order of placing.
  return candidates.toSorted((first, second) => startOf(first) - startOf(second))[0] ?? null;
}
