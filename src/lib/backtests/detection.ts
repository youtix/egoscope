// The routing of each new detected event (Lot 2: BKT-03, BKT-04, BKT-07, BKT-30, CL-BKT-28):
// the player's profile and coverage decide whether the event asks for a backtest request,
// an alert sheet, or an alert sheet "type not covered" with a supplement; the request asked
// for is created, born of the detection and attached to the event, or the event is attached
// to the player's request to do. Its caller, a detection pass or an action of the owner,
// produces the alert sheet and the tracked case, and a pass writes its own journal entry
// (DET-38 to DET-40): nothing here journals, since the requests' journal keys are the owner's
// actions, and nothing starts a recalculation (C-38). Attaching an event writes a link and no
// field of the request, so its row version stays (CL-IHM-18): its deadline and rank are
// derived at each read.
import 'server-only';

import { and, eq } from 'drizzle-orm';

import { backtestRequestEvents, events, followedPlayers } from '@/lib/db';
import { emit } from '@/lib/outbox';
import { err, ok } from '@/lib/result';
import { initialExtent, movedDeadline } from '@/lib/stats-engine';
import { validatedSheets } from '@/lib/taxonomy';
import { now } from '@/lib/time';

import { coverage, isProfiled } from './coverage';
import { requestingPlayer } from './detection-player';
import { ATTACHED_EVENT_COLUMNS, expectedGameReader, isDetectionActive } from './detection-reads';
import { plannedTypes } from './edit-plan';
import { sheetedTypes } from './request';
import { lockPlayers } from './request-player';
import { insertRequest, requestToDo } from './request-write';
import { ownerDay } from './supplements';

import type { AttachedRow } from './detection-reads';
import type { NewRequest, OpenRequest } from './request-write';
import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { EpochMs } from '@/lib/time';

/**
 * What a detected event triggers, by the player's profile and coverage (BKT-30, the
 * glossary's `RoutingCase`): a backtest request for a player not profiled, with no alert
 * sheet; an alert sheet for a profiled player whose coverage includes the event's type;
 * an alert sheet "type not covered by the backtest" and a supplement otherwise.
 */
export type RoutingCase = 'backtest_need' | 'alert_sheet' | 'alert_sheet_type_not_covered';

/**
 * The detected event to route, and the detection pass that recorded it, whose identifier the
 * facts carry (TEL-19); no pass for an event that an action of the owner creates or corrects,
 * whose routing emits no fact (TEL-18, CL-ALE-09).
 */
export type DetectedEventRouting = Readonly<{ eventId: number; passId?: string | undefined }>;

/**
 * What the routing did for a detected event (BKT-03, BKT-04, BKT-07, BKT-30): its case,
 * which tells the detection pass whether to produce an alert sheet and with which mention;
 * the request to do the event is attached to, created for it (`created`) or found, or null
 * when its case asks for none or none can be made; and whether the event's type is missing
 * from that request so that an update would include it (BKT-07, BKT-15, CL-BKT-08).
 */
export type DetectionRouting = Readonly<{
  routingCase: RoutingCase;
  request: OpenRequest | null;
  isTypeIncludable: boolean;
}>;

/**
 * Why an event cannot be routed: no detected event has its identifier, or the build is of
 * Lot 1, where nothing is detected and nothing is routed (BKT-03, CL-IHM-16).
 */
export type RoutingRefusal = 'event_not_found' | 'lot_inactive';

/** A detected event as the routing reads it, with its player's name. */
type DetectedEvent = AttachedRow &
  Readonly<{ playerId: string; eventTypeId: string; displayName: string }>;

/**
 * What the routing knows when the event asks for a request: the event, the player as the
 * prompt names them, the uncovered research types of a profiled player (undefined for a
 * player not profiled), the instant of the routing and the pass, if any.
 */
type Detection = Readonly<{
  event: DetectedEvent;
  player: NewRequest['player'];
  uncovered: ReadonlySet<string> | undefined;
  at: EpochMs;
  passId: string | undefined;
}>;

/** The request an event was attached to, and whether an update would add its type. */
type Attachment = Pick<DetectionRouting, 'request' | 'isTypeIncludable'>;

const NO_REQUEST: Attachment = { request: null, isTypeIncludable: false };

/** The detected event `eventId` with its player, or undefined when there is none. */
async function detectedEvent(tx: Transaction, eventId: number): Promise<DetectedEvent | undefined> {
  const [row] = await tx
    .select({
      ...ATTACHED_EVENT_COLUMNS,
      playerId: events.playerId,
      eventTypeId: events.eventTypeId,
      displayName: followedPlayers.displayName,
    })
    .from(events)
    .innerJoin(followedPlayers, eq(followedPlayers.id, events.playerId))
    .where(and(eq(events.id, eventId), eq(events.origin, 'detected')));
  return row;
}

/**
 * The case of the event (BKT-10, BKT-30, CL-BKT-03) and, when it asks for a supplement,
 * the research types that the coverage does not include: the coverage is consulted for a
 * profiled player only, and a type it does not list, such as a calendar-derived type, is
 * never routed by coverage.
 */
async function routingOf(
  tx: Transaction,
  event: DetectedEvent,
): Promise<Readonly<{ routingCase: RoutingCase; uncovered?: ReadonlySet<string> }>> {
  if (!(await isProfiled(tx, event.playerId))) {
    return { routingCase: 'backtest_need' };
  }
  const entries = await coverage(tx, event.playerId);
  const entry = entries.find(({ eventTypeId }) => eventTypeId === event.eventTypeId);
  if (entry === undefined || entry.isIncluded) {
    return { routingCase: 'alert_sheet' };
  }
  const uncovered = entries.filter(({ isIncluded }) => !isIncluded);
  return {
    routingCase: 'alert_sheet_type_not_covered',
    uncovered: new Set(uncovered.map(({ eventTypeId }) => eventTypeId)),
  };
}

/** Links the event to the request, at the instant of the routing; once (BKT-03, BKT-07). */
async function link(tx: Transaction, requestId: number, { event, at }: Detection): Promise<void> {
  await tx
    .insert(backtestRequestEvents)
    .values({
      backtestRequestId: requestId,
      playerEventId: event.playerEventId,
      attachedAt: new Date(at),
    })
    .onConflictDoNothing();
}

/**
 * Whether the request lacks the event's type and an update would add it (BKT-07, BKT-15,
 * CL-BKT-08): a validated research type that the request does not plan, a type that a
 * reduction took out staying planned (CL-BKT-07).
 */
async function isIncludable(
  tx: Transaction,
  requestId: number,
  eventTypeId: string,
): Promise<boolean> {
  const planned = await plannedTypes(tx, requestId);
  if (planned.some((type) => type.eventTypeId === eventTypeId)) {
    return false;
  }
  const sheets = await validatedSheets(tx, 'research_prompt');
  return sheets.some((sheet) => sheet.id === eventTypeId);
}

/**
 * Attaches the event to the player's request to do (BKT-07, BKT-14, BKT-18, CL-BKT-28),
 * whose deadline and rank every read then derives again; when the urgent deadline moves,
 * to the event's expected game, for a player not profiled, emits
 * `backtest_request_deadline_changed` in the pass (TEL-09, CL-TEL-18), and nothing when it
 * stays, for a profiled player, whose alert message announces it (TEL-11), or outside a
 * pass, for an action of the owner, which is never notified (TEL-18).
 */
async function attachDetectedEvent(
  tx: Transaction,
  detection: Detection,
  request: OpenRequest,
): Promise<Attachment> {
  const { event, at, passId } = detection;
  const attached = await tx
    .select(ATTACHED_EVENT_COLUMNS)
    .from(backtestRequestEvents)
    .innerJoin(events, eq(events.id, backtestRequestEvents.playerEventId))
    .where(eq(backtestRequestEvents.backtestRequestId, request.id));
  const withGame = await expectedGameReader(tx, event.playerId, [...attached, event]);
  await link(tx, request.id, detection);
  const moved = movedDeadline(
    attached.map((row) => withGame(row)),
    withGame(event),
    at,
  );
  if (passId !== undefined && moved !== undefined && detection.uncovered === undefined) {
    const deadlineGameId = moved.expectedGame.gameId;
    const fact = {
      backtestRequestId: request.id,
      deadlineGameId,
      playerEventId: moved.playerEventId,
    };
    await emit(tx, { kind: 'backtest_request_deadline_changed', ...fact }, passId);
  }
  return { request, isTypeIncludable: await isIncludable(tx, request.id, event.eventTypeId) };
}

/**
 * The request born of the detection (BKT-03, BKT-04, BKT-09, CL-BKT-22): for a player not
 * profiled, an initial request over every research type; for a profiled one, a supplement
 * over every research type that his coverage does not include, each never covered, hence
 * over his whole career; created on the owner's day; or none when no research type has a
 * day to research (BKT-02, BKT-08).
 */
async function newRequest(
  tx: Transaction,
  { player, uncovered, at }: Detection,
): Promise<NewRequest | undefined> {
  const sheets = await validatedSheets(tx, 'research_prompt');
  const requested =
    uncovered === undefined ? sheets : sheets.filter((sheet) => uncovered.has(sheet.id));
  const createdOn = await ownerDay(tx, at);
  const extent = initialExtent(
    requested.map((sheet) => ({ eventTypeId: sheet.id, isCalendarDerived: false })),
    player.firstNbaGameOn ?? undefined,
    createdOn,
  );
  if (!extent.ok) {
    return undefined;
  }
  return {
    player,
    kind: uncovered === undefined ? 'initial' : 'supplement',
    trigger: { trigger: 'detection' },
    createdAt: at,
    createdOn,
    types: sheetedTypes(requested, extent.requestedTypes),
  };
}

/**
 * Creates the request born of the detection, attached to the event (BKT-03, BKT-04): for
 * a player not profiled it emits `backtest_request_to_do` in the pass (TEL-09); the
 * supplement of a profiled player is announced by the alert message instead (TEL-11), and a
 * request that follows from an action of the owner, outside a pass, is not notified (TEL-18).
 * When another transaction has just created his request to do, the event is attached to
 * that one (BKT-07).
 */
async function createFromDetection(tx: Transaction, detection: Detection): Promise<Attachment> {
  const planned = await newRequest(tx, detection);
  if (planned === undefined) {
    return NO_REQUEST;
  }
  const request = await insertRequest(tx, planned);
  if (!request.created) {
    return attachDetectedEvent(tx, detection, request);
  }
  await link(tx, request.id, detection);
  const { uncovered, passId } = detection;
  if (uncovered === undefined && passId !== undefined) {
    await emit(tx, { kind: 'backtest_request_to_do', backtestRequestId: request.id }, passId);
  }
  return { request, isTypeIncludable: false };
}

/**
 * Routes a new detected event inside the transaction of its caller, a detection pass or an
 * action of the owner (BKT-03, BKT-04, BKT-07, BKT-30, CL-BKT-28). Its case comes from the
 * player's profile and coverage. When it asks for a request, for an active player only
 * (CL-JOU-05): the event is attached to their request to do when they have one, otherwise a
 * request born of the detection is created and attached to it, an initial request for a player
 * not profiled, a supplement over every uncovered research type for a profiled one. For a
 * profiled player whose coverage includes the type, the alert sheet alone: nothing is
 * attached, no deadline moves and no fact is emitted. With `passId`, the facts carry it;
 * without it, for an action of the owner, the request and the link are the same and no fact is
 * emitted, since what follows at once from such an action is not notified (TEL-18,
 * CL-ALE-09). Refused for an identifier that names no detected event, and in Lot 1, before any
 * read or write, the lock included.
 *
 * Whatever the case, it takes the player's row `FOR SHARE` right after it reads the event,
 * until the caller's transaction ends, and judges the status read under that lock (JOU-19,
 * CL-BKT-32): a withdrawal that comes later waits, then cancels the request made here; one
 * that came first is waited for, then read. A caller that goes on, in the same transaction, to
 * an operation that takes a stronger lock on that row, such as the placement of an alert
 * sheet, takes that stronger lock itself first, or two such transactions on one player could
 * wait for each other. A caller that locks an event or an article part of the player before
 * this call takes the player's row first, before that lock; the lock taken here is then a free
 * re-lock.
 */
export async function routeDetectedEvent(
  tx: Transaction,
  { eventId, passId }: DetectedEventRouting,
): Promise<Result<DetectionRouting, RoutingRefusal>> {
  if (!isDetectionActive()) {
    return err('lot_inactive');
  }
  const event = await detectedEvent(tx, eventId);
  if (event === undefined) {
    return err('event_not_found');
  }
  const statuses = await lockPlayers(tx, [event.playerId]);
  const { routingCase, uncovered } = await routingOf(tx, event);
  const player =
    routingCase === 'alert_sheet'
      ? undefined
      : await requestingPlayer(tx, event, statuses.get(event.playerId));
  if (player === undefined) {
    return ok({ routingCase, ...NO_REQUEST });
  }
  const detection: Detection = { event, player, uncovered, at: now(), passId };
  const open = await requestToDo(tx, event.playerId);
  const attachment =
    open === undefined
      ? await createFromDetection(tx, detection)
      : await attachDetectedEvent(tx, detection, open);
  return ok({ routingCase, ...attachment });
}
