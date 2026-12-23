// The composition of the messages of a backtest request (TEL-09, TEL-10, TEL-23, BKT-16,
// BKT-18, CL-TEL-18): the request as `backtests.get` reads it now, its deadline, the event
// that the message's rows hold, and whether the request is still to do.

import { and, desc, eq, inArray, lt } from 'drizzle-orm';

import { get } from '@/lib/backtests';
import { events, games, notificationMessageFacts, notificationMessages } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { ok } from '@/lib/result';
import { toEpochMs } from '@/lib/time';

import {
  designations,
  factState,
  hasStarted,
  instant,
  messageGame,
  messageGameOf,
  playerOf,
  present,
  teamName,
} from './compose-reads';

import type { ComposeContext, ComposeOutcome, FactRow, Reader } from './compose-reads';
import type { EventDesignation, MessageGame } from './templates/data';
import type { RequestDetail } from '@/lib/backtests';
import type { TipOff } from '@/lib/time';

/** The start of the game `gameId` as the schedule holds it now (CL-SUI-13), null for none. */
async function tipOffOf(db: Reader, gameId: number | null): Promise<TipOff | null> {
  if (gameId === null) {
    return null;
  }
  const [game] = await db
    .select({ scheduledStartAt: games.scheduledStartAt, isStartTimeTbd: games.isStartTimeTbd })
    .from(games)
    .where(eq(games.id, gameId));
  const { scheduledStartAt, isStartTimeTbd } = present(game, 'game');
  return { scheduledStartAt: instant(scheduledStartAt), isStartTimeTbd };
}

/** The deadline of a request now: its player's next game, null while none is known (BKT-18). */
async function deadlineOf(db: Reader, request: RequestDetail): Promise<MessageGame | null> {
  const { deadline, nextGame } = request;
  if (nextGame === null || deadline.kind !== 'game') {
    return null;
  }
  const tipOff = {
    gameId: nextGame.gameId,
    scheduledStartAt: toEpochMs(deadline.scheduledStartAt),
    isStartTimeTbd: deadline.isStartTimeTbd,
  };
  const opponentName = await teamName(db, nextGame.opponentTeamId);
  return messageGame(tipOff, opponentName, nextGame.venue === 'home');
}

/** The event of a request message, the one its rows hold (TEL-06, §1.5), with its type. */
async function requestEvent(
  context: ComposeContext,
): Promise<Readonly<{ event: EventDesignation; eventTypeId: string }>> {
  const [first] = context.eventIds;
  const eventId = present(first, 'event');
  const named = await designations(context.db, [eventId]);
  const [row] = await context.db
    .select({ eventTypeId: events.eventTypeId })
    .from(events)
    .where(eq(events.id, eventId));
  return {
    event: present(named.get(eventId), 'event'),
    eventTypeId: present(row, 'event').eventTypeId,
  };
}

/** The request of a fact read now, with its player's name and team. */
async function requestOf(context: ComposeContext, fact: FactRow) {
  const id = present(fact.backtestRequestId, 'request');
  const request = present(await get(context.db, id, context.now), 'request');
  const player = await playerOf(context.db, request.player.id);
  return {
    request,
    player,
    playerId: request.player.id,
    url: context.url(paths.request(request.id)),
  };
}

/**
 * A request to do (TEL-09, TEL-21, BKT-18): the player without a backtest and his team, the
 * event of the message, the deadline now and the time left from the composition, and whether
 * the game the message was created for has started. The fact holds while the request is
 * still to do, neither imported nor canceled (TEL-23). For its line in a digest it reads no
 * event, which the digest's rows carry (CL-TEL-31).
 */
export async function composeRequest(
  context: ComposeContext,
  fact: FactRow,
): Promise<ComposeOutcome> {
  const read = await requestOf(context, fact);
  const { request, player } = read;
  const created = await tipOffOf(context.db, context.message.gameId);
  const hasTipOffPassed = hasStarted(created?.scheduledStartAt, context.now);
  const named = context.isDigestLine ? null : await requestEvent(context);
  return ok({
    data: {
      kind: 'backtest_request_to_do',
      playerName: player.name,
      teamName: player.teamName,
      event: named?.event ?? null,
      deadline: await deadlineOf(context.db, request),
      composedAt: context.now,
      tipOffPassed: hasTipOffPassed,
      isUrgent: context.message.isUrgent,
      requestUrl: read.url,
    },
    url: read.url,
    facts: [factState(fact, request.status === 'to_do', hasTipOffPassed)],
  });
}

/**
 * The deadline a request had before the change of `fact`: that of its latest earlier change,
 * else the game its first message was created for, null when none was known (CL-TEL-18).
 */
async function previousDeadline(
  db: Reader,
  fact: FactRow,
  requestId: number,
): Promise<TipOff | null> {
  const [earlier] = await db
    .select({
      kind: notificationMessageFacts.messageKind,
      deadlineGameId: notificationMessageFacts.deadlineGameId,
      gameId: notificationMessages.gameId,
    })
    .from(notificationMessageFacts)
    .innerJoin(
      notificationMessages,
      eq(notificationMessages.id, notificationMessageFacts.messageId),
    )
    .where(
      and(
        eq(notificationMessageFacts.backtestRequestId, requestId),
        inArray(notificationMessageFacts.messageKind, [
          'backtest_request_to_do',
          'deadline_changed',
        ]),
        lt(notificationMessageFacts.id, fact.id),
      ),
    )
    .orderBy(desc(notificationMessageFacts.id))
    .limit(1);
  if (earlier === undefined) {
    return null;
  }
  return tipOffOf(
    db,
    earlier.kind === 'deadline_changed' ? earlier.deadlineGameId : earlier.gameId,
  );
}

/**
 * A new event that moves a request's deadline (TEL-09, CL-TEL-18): the event, the new
 * deadline game of the fact and the previous one, and whether the request would take in the
 * event's type. The fact holds while the request is still to do (TEL-23). For its line in a
 * digest it reads no event, which the digest's rows carry (CL-TEL-31).
 */
export async function composeDeadlineChanged(
  context: ComposeContext,
  fact: FactRow,
): Promise<ComposeOutcome> {
  const read = await requestOf(context, fact);
  const { request, player } = read;
  const gameId = present(fact.deadlineGameId, 'deadline game');
  const deadline = await messageGameOf(context.db, gameId, read.playerId);
  const hasTipOffPassed = hasStarted(deadline.scheduledStartAt, context.now);
  const named = context.isDigestLine ? null : await requestEvent(context);
  const requested = request.types.filter((type) => type.isRequested);
  return ok({
    data: {
      kind: 'deadline_changed',
      playerName: player.name,
      event: named?.event ?? null,
      deadline,
      composedAt: context.now,
      previousDeadline: await previousDeadline(context.db, fact, request.id),
      typeNotInRequest:
        named !== null && requested.every((type) => type.eventTypeId !== named.eventTypeId),
      tipOffPassed: hasTipOffPassed,
      isUrgent: context.message.isUrgent,
      requestUrl: read.url,
    },
    url: read.url,
    facts: [factState(fact, request.status === 'to_do', hasTipOffPassed)],
  });
}

/**
 * The reminder of a detection-born request still to do before its deadline game (TEL-10,
 * TEL-21). The fact holds while the request is still to do (TEL-23).
 */
export async function composeReminder(
  context: ComposeContext,
  fact: FactRow,
): Promise<ComposeOutcome> {
  const read = await requestOf(context, fact);
  const gameId = present(fact.deadlineGameId, 'deadline game');
  const deadline = await messageGameOf(context.db, gameId, read.playerId);
  return ok({
    data: {
      kind: 'deadline_reminder',
      playerName: read.player.name,
      deadline,
      leadHours: await getParam(context.db, 'notifications.reminderLeadHours'),
      isUrgent: context.message.isUrgent,
      requestUrl: read.url,
    },
    url: read.url,
    facts: [
      factState(
        fact,
        read.request.status === 'to_do',
        hasStarted(deadline.scheduledStartAt, context.now),
      ),
    ],
  });
}
