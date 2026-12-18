// The urgency of a backtest request in Lot 2 (BKT-18, CL-BKT-23, CL-BKT-24), derived
// whenever it is read and never stored: the timing of each detected event attached to the
// request, from the expected game of its case, and the urgent deadline that the upcoming
// ones give the request. The caller reads the expected games, the deemed start of a game
// whose time is to be determined included (STA-31, CL-STA-14), and the instant of the
// read: this part only compares instants.

import type { EpochMs, GameId, PlayerEventId } from '../types';

/**
 * Whether the measured game of an attached detected event is still ahead, « à venir »,
 * or already started, « joué » (BKT-18, CL-BKT-23).
 */
export type MeasuredGameTiming = 'upcoming' | 'played';

/**
 * The expected game of an attached event's case (SUI-03, SUI-18, CL-BKT-23): its
 * identifier and its scheduled start, the deemed start while its time is to be determined
 * (CL-BKT-24).
 */
export type UrgencyGame = Readonly<{ gameId: GameId; scheduledStartAt: EpochMs }>;

/**
 * A detected event attached to a request, as its urgency reads it (BKT-14, BKT-18,
 * CL-BKT-23): its identifier, whether it is dismissed, and its case's expected game, null
 * while none is known (STA-26). A withdrawn event has no link left, so it is never given.
 */
export type AttachedEventGame = Readonly<{
  playerEventId: PlayerEventId;
  isDismissed: boolean;
  expectedGame: UrgencyGame | null;
}>;

/** An attached event that gives its request an urgent deadline: its expected game is known. */
export type UrgentEvent<T extends AttachedEventGame> = T & Readonly<{ expectedGame: UrgencyGame }>;

/**
 * The timing of an attached event's measured game at `at` (BKT-18, CL-BKT-23): upcoming
 * until the scheduled start of its expected game, played from that start, even while its
 * case still waits for its statistics, its mapping or the check of its dating.
 */
export function measuredGameTiming(game: UrgencyGame, at: EpochMs): MeasuredGameTiming {
  return at < game.scheduledStartAt ? 'upcoming' : 'played';
}

// An event whose expected game is not known comes after those whose game is.
function unknownGameRank(event: AttachedEventGame): number {
  return event.expectedGame === null ? 1 : 0;
}

// The order of the attached events, key after key: those whose expected game is known
// first, by its start, earliest first; identifiers, distinct for distinct events, break
// the ties that remain.
function compareAttached(one: AttachedEventGame, other: AttachedEventGame): number {
  const differences = [
    unknownGameRank(one) - unknownGameRank(other),
    (one.expectedGame?.scheduledStartAt ?? 0) - (other.expectedGame?.scheduledStartAt ?? 0),
  ];
  return (
    differences.find((difference) => difference !== 0) ?? one.playerEventId - other.playerEventId
  );
}

/**
 * The attached events of a request in the order its screen lists them (BKT-18, CL-BKT-23,
 * CL-BKT-24): by the start of their expected game, earliest first, the deemed start for a
 * game whose time is to be determined; those whose expected game is not known after the
 * others; then by identifier, so that the order never depends on the order given.
 */
export function orderAttachedEvents<T extends AttachedEventGame>(
  events: readonly T[],
): readonly T[] {
  return events.toSorted(compareAttached);
}

/**
 * The attached event that gives a request its urgent deadline at `at` (BKT-14, BKT-18,
 * CL-BKT-23): of the events neither dismissed nor withdrawn whose measured game is
 * upcoming, the one whose expected game starts first, the lowest identifier among those of
 * one start; none, and the request is not urgent, when no such event is left. An event
 * whose expected game is not known gives neither a deadline nor urgency.
 */
export function urgentEvent<T extends AttachedEventGame>(
  events: readonly T[],
  at: EpochMs,
): UrgentEvent<T> | undefined {
  return orderAttachedEvents(events).find(
    (event): event is UrgentEvent<T> =>
      !event.isDismissed &&
      event.expectedGame !== null &&
      measuredGameTiming(event.expectedGame, at) === 'upcoming',
  );
}

/**
 * Whether attaching `added` to a request whose attached events are `attached` changes its
 * urgent deadline at `at`, which the « échéance modifiée » message reports (BKT-07,
 * TEL-09, CL-TEL-18): the event that gives the new deadline, when the request had none or
 * had a later game; none when the deadline stays the same game.
 */
export function movedDeadline<T extends AttachedEventGame>(
  attached: readonly T[],
  added: T,
  at: EpochMs,
): UrgentEvent<T> | undefined {
  const before = urgentEvent(attached, at);
  const after = urgentEvent([...attached, added], at);
  return after?.expectedGame.gameId === before?.expectedGame.gameId ? undefined : after;
}
