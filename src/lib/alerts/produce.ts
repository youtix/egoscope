// The production of alert sheets (ALE-01, ALE-03, ALE-04, ALE-06, ALE-13, ALE-20, TEL-18,
// CL-ALE-09, CL-ALE-13, CL-ALE-14, CL-ALE-21): an event that a sheet may hold is placed
// among the sheets of its player by the engine's grouping rule, and either gets a new
// sheet or joins the sheet of its game. Every value is read inside the caller's
// transaction, so that a rollback leaves nothing behind. No message is sent from here:
// the joinings are returned for the notifications to name them.
import 'server-only';

import { eq, inArray } from 'drizzle-orm';

import { isProfiled } from '@/lib/backtests';
import { events, followedPlayers } from '@/lib/db';
import { getEvent } from '@/lib/events';
import { get } from '@/lib/players';
import { err, ok } from '@/lib/result';
import { placeEvent } from '@/lib/stats-engine';
import { getType } from '@/lib/taxonomy';

import { groupingSheets } from './grouping-sheets';
import { eventExpectedGame } from './produce-expected-game';
import { joinSheet, produceSheet } from './produce-sheet';

import type { Writer } from './outcome-changes';
import type { EventExpectedGame, ExpectedGameSubject } from './produce-expected-game';
import type { PlacementTrigger } from './produce-facts';
import type { PlaceableEvent, SheetJoining } from './produce-sheet';
import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { SheetEvent } from '@/lib/stats-engine';

/** Why an event gets no sheet (ALE-01, ALE-04, DET-39, DET-40, CL-ALE-13). */
type NotPlacedReason =
  | 'event_not_found'
  | 'historical_event'
  | 'event_dismissed'
  | 'player_not_active'
  | 'type_not_validated'
  | 'player_not_profiled';

/** What a placement did: no sheet with its reason, the sheet already holding the event, a new sheet, or a joining. */
export type Placement =
  | Readonly<{ kind: 'not_placed'; reason: NotPlacedReason }>
  | Readonly<{ kind: 'already_placed'; sheetId: number }>
  | Readonly<{ kind: 'produced'; sheetId: number }>
  | Readonly<{ kind: 'joined'; joining: SheetJoining }>;

/** An event that a sheet may hold, with its player's current team. */
type Placeable = Readonly<{ event: PlaceableEvent; teamId: number | null }>;

/**
 * Locks the row of the player of the event `eventId` until `tx` ends, before the event or
 * the player is judged (ALE-01, ALE-03): the placements of one player wait for one another,
 * and what follows reads a dismissal, an erasure, a pause or a withdrawal that committed
 * while the lock was awaited. `no key update`, neither weaker nor stronger: two placements
 * would both hold a share lock, and `update` would block the key check of a recalculation or
 * a fetch that inserts rows of that player, and could deadlock with it. No test on one
 * connection can tell.
 */
async function lockPlayerOf(tx: Transaction, eventId: number): Promise<void> {
  const ofEvent = tx
    .select({ playerId: events.playerId })
    .from(events)
    .where(eq(events.id, eventId));
  await tx
    .select({ id: followedPlayers.id })
    .from(followedPlayers)
    .where(inArray(followedPlayers.id, ofEvent))
    .for('no key update');
}

/** The event `eventId` when it is one that a sheet holds: detected or calendar-derived, not dismissed. */
async function placeableEventOf(
  tx: Transaction,
  eventId: number,
): Promise<Result<PlaceableEvent, NotPlacedReason>> {
  const event = await getEvent(tx, eventId);
  if (event === null) {
    return err('event_not_found');
  }
  if (event.origin === 'historical') {
    return err('historical_event');
  }
  return event.origin === 'detected' && event.detectedStatus === 'dismissed'
    ? err('event_dismissed')
    : ok(event);
}

/**
 * The event `eventId` when a sheet may hold it (ALE-01, ALE-04, DET-39, DET-40, CL-ALE-13):
 * detected or calendar-derived, not dismissed, of an active player and a validated type,
 * and, when detected, of a profiled player; a calendar-derived event needs no profile.
 */
async function eligibleEventOf(
  tx: Transaction,
  eventId: number,
): Promise<Result<Placeable, NotPlacedReason>> {
  const placeable = await placeableEventOf(tx, eventId);
  if (!placeable.ok) {
    return placeable;
  }
  const event = placeable.value;
  const player = await get(tx, event.playerId);
  if (player?.status !== 'active') {
    return err('player_not_active');
  }
  const type = await getType(tx, event.eventTypeId);
  if (type?.status !== 'validated') {
    return err('type_not_validated');
  }
  if (event.origin === 'detected' && !(await isProfiled(tx, event.playerId))) {
    return err('player_not_profiled');
  }
  return ok({ event, teamId: player.currentTeamId });
}

/** What the expected-game read of an event takes: its reference instant, or its derived game (CL-ALE-13). */
function subjectOf(event: PlaceableEvent): ExpectedGameSubject {
  return event.origin === 'detected'
    ? { origin: 'detected', playerId: event.playerId, referenceAt: event.referenceDate.at }
    : { origin: 'calendar', playerId: event.playerId, derivedGameId: event.derivedGameId };
}

/** The event as the grouping places it (ALE-03, CL-ALE-13): by its expected game at detection, or by its derived game. */
function groupingEventOf(event: PlaceableEvent, expected: EventExpectedGame | null): SheetEvent {
  const { playerEventId: eventId, playerId } = event;
  if (event.origin === 'calendar') {
    return { origin: 'calendar', eventId, playerId, derivedGameId: event.derivedGameId };
  }
  const gameId = expected?.state === 'current' ? expected.live.game.id : null;
  return { origin: 'detected', eventId, playerId, expectedGameIdAtDetection: gameId };
}

/**
 * Where the grouping puts the event (ALE-03, CL-ALE-21): what its expected game is read
 * from, and the game a detected event expects at detection, read once here.
 */
async function groupingOf(tx: Transaction, event: PlaceableEvent) {
  const subject = subjectOf(event);
  const detected = subject.origin === 'detected' ? await eventExpectedGame(tx, subject) : null;
  const sheets = await groupingSheets(tx, event.playerId);
  return { placement: placeEvent(groupingEventOf(event, detected), sheets), subject, detected };
}

/**
 * Places the event `eventId` on a sheet in `tx` (ALE-01, ALE-03, ALE-04, ALE-13, ALE-14,
 * ALE-20, TEL-18, CL-ALE-09, CL-ALE-13, CL-ALE-14, CL-ALE-21), whatever triggered it: no
 * sheet for an event that eligibleEventOf refuses; nothing for an event already on one;
 * otherwise, the player's placements waiting for one another, it joins the sheet of his
 * whose game at detection is its expected game at detection, a calendar-derived event's
 * being its derived game, or gets a new sheet, related to his sheets already ending on its
 * game. The facts follow `trigger`. A caller that places events of several players in one
 * transaction locks their rows itself first, `no key update` and in ascending identifier:
 * the lock taken here is then already granted.
 */
export async function placeSheetEvent(
  tx: Transaction,
  eventId: number,
  trigger: PlacementTrigger,
): Promise<Placement> {
  await lockPlayerOf(tx, eventId);
  const eligible = await eligibleEventOf(tx, eventId);
  if (!eligible.ok) {
    return { kind: 'not_placed', reason: eligible.error };
  }
  const { event, teamId } = eligible.value;
  const { placement, subject, detected } = await groupingOf(tx, event);
  if (placement.kind === 'already_placed') {
    return { kind: 'already_placed', sheetId: placement.sheet.number };
  }
  if (placement.kind === 'joins') {
    const joined = { sheetId: placement.sheet.number, event };
    return { kind: 'joined', joining: await joinSheet(tx, joined, trigger) };
  }
  const expected = detected ?? (await eventExpectedGame(tx, subject));
  return {
    kind: 'produced',
    sheetId: await produceSheet(tx, { event, teamId, expected }, trigger),
  };
}

/**
 * Places the event `eventId` on a sheet, in one transaction of `db` or inside the caller's
 * (ALE-01, ALE-03, ALE-04, ALE-20, TEL-18, CL-ALE-09, CL-ALE-13): after the owner's action,
 * without `passId`, no fact is emitted; after a detection pass, its facts carry `passId`.
 * Gives the joinings it made, the sheet and the event, none when the event got a new sheet,
 * was already on one or may have none.
 */
export async function addEvent(
  db: Writer,
  eventId: number,
  passId?: string,
): Promise<readonly SheetJoining[]> {
  const trigger: PlacementTrigger =
    passId === undefined ? { kind: 'owner_action' } : { kind: 'pass', passId };
  return db.transaction(async (tx) => {
    const placement = await placeSheetEvent(tx, eventId, trigger);
    return placement.kind === 'joined' ? [placement.joining] : [];
  });
}
