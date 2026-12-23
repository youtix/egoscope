import assert from 'node:assert/strict';

import { and, eq, inArray, or } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  backtestRequests,
  backtestRequestTypes,
  createTestDatabase,
  games,
  notificationMessageFacts,
  notificationMessages,
  teams,
  teamSourceRefs,
} from '@/lib/db';
import { getParam } from '@/lib/params';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertArticle,
  insertArticleAttachment,
  insertArticlePart,
  insertClassificationFact,
  insertClassificationResult,
  insertDetectedEvent,
  insertEventType,
  insertLeagueSeason,
  insertMessageEvent,
  insertMessageFact,
  insertNotificationMessage,
  insertPlayer,
  insertPressSource,
  insertRequest,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { composeDeadlineChanged, composeRequest } from './compose-requests';
import { renderMessage } from './templates';

import type {
  BacktestRequestToDoData,
  DeadlineChangedData,
  EventDesignation,
  MessageGame,
} from './templates/data';
import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

// The messages of a backtest request composed at send time (TEL-09, TEL-10, TEL-23, BKT-18):
// the request as it stands, its deadline now and the time left from the composition.

const BASE = 'https://egoscope.example.test';
// The composition only reads (TEL-02): each one runs in a transaction that refuses any write.
const READ_ONLY = { accessMode: 'read only' } as const;
// Any identifier the database gave a fact row.
const AN_ID: unknown = expect.any(Number);
const P01 = leaguePlayerId('p01');
const OUTLET = 'Hoop Ledger';
const FEUD = 'locker-room-feud';
// Two days before the game of team 1 on 10 November, its deadline then.
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17));
const REFERENCE = toEpochMs(Date.UTC(2026, 10, 8, 9));
const DEADLINE_DAY = '2026-11-10';
const LATER_DAY = '2026-11-13';
// After the last game of the reference data's 2026-27 season: no next game is known then.
const AFTER_SEASON = toEpochMs(Date.UTC(2027, 8, 1));
const CLASSIFIED = { status: 'classified', queueEntryKind: null, queuedAt: null } as const;
const ATTACHED = { outcome: 'attached', notRelevantReason: null, detectionConfidence: 85 } as const;
const EVENT: EventDesignation = {
  origin: 'detected',
  typeName: 'Media storm',
  source: { outletName: OUTLET, publishedAt: REFERENCE, precision: 'exact' },
};

/** The absolute address of a screen of the app (TEL-07). */
const onBase = (path: string) => `${BASE}${path}`;

/** The composer, loaded afresh with the deployment's address (TEL-07). */
async function load() {
  vi.resetModules();
  vi.stubEnv('APP_BASE_URL', BASE);
  return import('./compose');
}

describe('the composition of a request message', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  type GameRow = typeof games.$inferSelect;

  let db: Database;
  let zone: string;
  let teamOneId: number;
  let teamOneName: string;
  let requestId: number;
  let deadlineGame: GameRow;

  /** The game that team 1 plays on the US date `day`. */
  const gameOn = async (day: string): Promise<GameRow> => {
    const ofTeam = or(eq(games.homeTeamId, teamOneId), eq(games.awayTeamId, teamOneId));
    const [game] = await db
      .select()
      .from(games)
      .where(and(eq(games.gameDayOn, day), ofTeam));
    if (game === undefined) {
      throw new Error(`Team 1 has no game on ${day}.`);
    }
    return game;
  };

  /** A game of team 1 as a message names it for its player: the other team its opponent. */
  const named = async (game: GameRow, day: string): Promise<MessageGame> => {
    const isHome = game.homeTeamId === teamOneId;
    const [opponent] = await db
      .select({ name: teams.name })
      .from(teams)
      .where(eq(teams.id, (isHome ? game.awayTeamId : game.homeTeamId) ?? 0));
    return {
      gameId: game.id,
      scheduledStartAt: toEpochMs(game.scheduledStartAt.getTime()),
      isStartTimeTbd: game.isStartTimeTbd,
      usDate: toIsoDate(day),
      opponentName: opponent?.name ?? '',
      isHome,
    };
  };

  /** The detected event of the player of type `typeId`, with its reference source. */
  const referencedEvent = async (typeId = 'media-storm') => {
    const event = await insertDetectedEvent(db, {
      playerId: P01,
      overrides: {
        eventTypeId: typeId,
        sheetEventTypeId: typeId,
        referenceAt: new Date(REFERENCE),
      },
    });
    const { id: pressSourceId } = await insertPressSource(db);
    const article = await insertArticle(db, {
      pressSourceId,
      overrides: {
        outletName: OUTLET,
        retainedPublishedAt: new Date(REFERENCE),
        firstCollectedAt: new Date(REFERENCE),
        processingStatus: 'attached',
      },
    });
    const part = await insertArticlePart(db, {
      articleId: article.id,
      playerId: P01,
      overrides: CLASSIFIED,
    });
    const result = await insertClassificationResult(db, { articlePartId: part.id });
    const fact = await insertClassificationFact(db, {
      classificationResultId: result.id,
      overrides: { ...ATTACHED, eventTypeId: typeId },
    });
    await insertArticleAttachment(db, {
      articleId: article.id,
      playerEventId: event.id,
      classificationFactId: fact.id,
      overrides: { isReference: true },
    });
    return event;
  };

  /** A message of the request of kind `kind` about the event, created for the game `gameId`. */
  const requestMessage = async (
    kind: 'backtest_request_to_do' | 'deadline_changed' | 'deadline_reminder',
    eventId: number | null,
    deadlineGameId: number | null = null,
  ) => {
    const message = await insertNotificationMessage(db, {
      overrides: { kind, playerId: P01, gameId: deadlineGame.id },
    });
    await insertMessageFact(db, {
      message,
      overrides: { backtestRequestId: requestId, deadlineGameId },
    });
    if (eventId !== null) {
      await insertMessageEvent(db, { messageId: message.id, playerEventId: eventId });
    }
    return message;
  };

  const composeAt = async (messageId: number, at: EpochMs = NOW) => {
    const { composeMessage } = await load();
    return db.transaction(async (tx) => composeMessage(tx, messageId, at), READ_ONLY);
  };

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertEventType(db);
    await insertEventType(db, { id: FEUD, name: 'Locker-room feud' });
    await insertLeagueSeason(db, '2025-26');
    await insertLeagueSeason(db, '2026-27');
    const [teamOne] = await db
      .select({ id: teamSourceRefs.teamId, name: teams.name })
      .from(teamSourceRefs)
      .innerJoin(teams, eq(teams.id, teamSourceRefs.teamId))
      .where(eq(teamSourceRefs.sourceTeamRef, '1'));
    teamOneId = teamOne?.id ?? 0;
    teamOneName = teamOne?.name ?? '';
    await insertPlayer(db, { overrides: { currentTeamId: teamOneId } });
    ({ id: requestId } = await insertRequest(db, {
      playerId: P01,
      overrides: { createdAt: new Date(REFERENCE) },
    }));
    deadlineGame = await gameOn(DEADLINE_DAY);
    zone = await getParam(db, 'display.timeZone');
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TEL-09] [TEL-02] [BKT-18] [CL-BKT-24] writes the player and his team, the event, the deadline now and the time left from the composition', async () => {
    const event = await referencedEvent();
    const message = await requestMessage('backtest_request_to_do', event.id);
    const expected: BacktestRequestToDoData = {
      kind: 'backtest_request_to_do',
      playerName: 'Ansel Varga',
      teamName: teamOneName,
      event: EVENT,
      deadline: await named(deadlineGame, DEADLINE_DAY),
      composedAt: NOW,
      tipOffPassed: false,
      isUrgent: false,
      requestUrl: `${BASE}/backtests/${String(requestId)}`,
    };

    await expect(composeAt(message.id)).resolves.toStrictEqual({
      ok: true,
      value: {
        text: renderMessage(expected, zone),
        facts: [{ factId: AN_ID, holds: true, hasGameStarted: false }],
      },
    });
  });

  it('[TEL-23] [TEL-09] says the game of the request has not started 1 ms before its start, and has from its start', async () => {
    const event = await referencedEvent();
    const message = await requestMessage('backtest_request_to_do', event.id);
    const start = toEpochMs(deadlineGame.scheduledStartAt.getTime());

    const before = await composeAt(message.id, toEpochMs(start - 1));
    const at = await composeAt(message.id, start);

    expect(before.ok && before.value.facts.map((fact) => fact.hasGameStarted)).toStrictEqual([
      false,
    ]);
    expect(at.ok && at.value.facts.map((fact) => fact.hasGameStarted)).toStrictEqual([true]);
  });

  it('[TEL-09] [BKT-18] writes no deadline once the schedule holds no next game, and no game started for a message created without one', async () => {
    const event = await referencedEvent();
    const message = await requestMessage('backtest_request_to_do', event.id);
    await db
      .update(notificationMessages)
      .set({ gameId: null })
      .where(eq(notificationMessages.id, message.id));
    const expected: BacktestRequestToDoData = {
      kind: 'backtest_request_to_do',
      playerName: 'Ansel Varga',
      teamName: teamOneName,
      event: EVENT,
      deadline: null,
      composedAt: AFTER_SEASON,
      tipOffPassed: false,
      isUrgent: false,
      requestUrl: `${BASE}/backtests/${String(requestId)}`,
    };

    await expect(composeAt(message.id, AFTER_SEASON)).resolves.toStrictEqual({
      ok: true,
      value: {
        text: renderMessage(expected, zone),
        facts: [{ factId: AN_ID, holds: true, hasGameStarted: false }],
      },
    });
  });

  it('[TEL-23] says the request, its moved deadline and its reminder no longer hold once it is imported or canceled', async () => {
    const event = await referencedEvent();
    const message = await requestMessage('backtest_request_to_do', event.id);
    const reminder = await requestMessage('deadline_reminder', null, deadlineGame.id);
    const later = await gameOn(LATER_DAY);
    const moved = await requestMessage('deadline_changed', event.id, later.id);
    await db
      .update(backtestRequests)
      .set({ status: 'canceled', canceledAt: new Date(NOW) })
      .where(eq(backtestRequests.id, requestId));

    const canceled = await composeAt(message.id);
    const canceledReminder = await composeAt(reminder.id);
    const canceledMove = await composeAt(moved.id);
    await db
      .update(backtestRequests)
      .set({ status: 'imported', canceledAt: null, importedAt: new Date(NOW) })
      .where(eq(backtestRequests.id, requestId));
    const imported = await composeAt(message.id);

    expect(canceled.ok && canceled.value.facts.map((fact) => fact.holds)).toStrictEqual([false]);
    expect(imported.ok && imported.value.facts.map((fact) => fact.holds)).toStrictEqual([false]);
    expect(
      canceledReminder.ok && canceledReminder.value.facts.map((fact) => fact.holds),
    ).toStrictEqual([false]);
    expect(canceledMove.ok && canceledMove.value.facts.map((fact) => fact.holds)).toStrictEqual([
      false,
    ]);
  });

  it('[TEL-09] [CL-TEL-18] writes a moved deadline with the previous one, and says whether the request takes in the type', async () => {
    const event = await referencedEvent(FEUD);
    await requestMessage('backtest_request_to_do', event.id);
    const later = await gameOn(LATER_DAY);
    const message = await requestMessage('deadline_changed', event.id, later.id);
    const expected: DeadlineChangedData = {
      kind: 'deadline_changed',
      playerName: 'Ansel Varga',
      event: { ...EVENT, typeName: 'Locker-room feud' },
      deadline: await named(later, LATER_DAY),
      composedAt: NOW,
      previousDeadline: {
        scheduledStartAt: toEpochMs(deadlineGame.scheduledStartAt.getTime()),
        isStartTimeTbd: deadlineGame.isStartTimeTbd,
      },
      typeNotInRequest: true,
      tipOffPassed: false,
      isUrgent: false,
      requestUrl: `${BASE}/backtests/${String(requestId)}`,
    };

    const composed = await composeAt(message.id);

    expect(composed.ok && composed.value.text).toBe(renderMessage(expected, zone));
  });

  it('[BKT-18] [CL-BKT-24] [CL-STA-14] [CL-TEL-18] writes a deadline, a moved one and the previous one whose time is to be determined with their day and "time TBD", the time left in days', async () => {
    const event = await referencedEvent(FEUD);
    const later = await gameOn(LATER_DAY);
    await db
      .update(games)
      .set({ isStartTimeTbd: true })
      .where(inArray(games.id, [deadlineGame.id, later.id]));
    const toDo = await requestMessage('backtest_request_to_do', event.id);
    const moved = await requestMessage('deadline_changed', event.id, later.id);
    const deadline = await named(await gameOn(DEADLINE_DAY), DEADLINE_DAY);
    const expectedToDo: BacktestRequestToDoData = {
      kind: 'backtest_request_to_do',
      playerName: 'Ansel Varga',
      teamName: teamOneName,
      event: { ...EVENT, typeName: 'Locker-room feud' },
      deadline,
      composedAt: NOW,
      tipOffPassed: false,
      isUrgent: false,
      requestUrl: `${BASE}/backtests/${String(requestId)}`,
    };
    const expectedMove: DeadlineChangedData = {
      kind: 'deadline_changed',
      playerName: 'Ansel Varga',
      event: { ...EVENT, typeName: 'Locker-room feud' },
      deadline: await named(await gameOn(LATER_DAY), LATER_DAY),
      composedAt: NOW,
      previousDeadline: { scheduledStartAt: deadline.scheduledStartAt, isStartTimeTbd: true },
      typeNotInRequest: true,
      tipOffPassed: false,
      isUrgent: false,
      requestUrl: expectedToDo.requestUrl,
    };

    const composedToDo = await composeAt(toDo.id);
    const composedMove = await composeAt(moved.id);

    expect(deadline.isStartTimeTbd).toBe(true);
    expect(composedToDo.ok && composedToDo.value.text).toBe(renderMessage(expectedToDo, zone));
    expect(composedToDo.ok && composedToDo.value.text).toContain(', time TBD, against ');
    expect(composedToDo.ok && composedToDo.value.text).toContain(', in 2 days.');
    expect(composedMove.ok && composedMove.value.text).toBe(renderMessage(expectedMove, zone));
  });

  it('[CL-TEL-18] takes the previous deadline from the latest earlier message of the request, a change or the game of the request itself', async () => {
    const event = await referencedEvent();
    const later = await gameOn(LATER_DAY);
    await requestMessage('backtest_request_to_do', event.id);
    const second = await requestMessage('deadline_changed', event.id, later.id);
    const back = await requestMessage('deadline_changed', event.id, deadlineGame.id);

    const secondText = await composeAt(second.id);
    const backText = await composeAt(back.id);

    const base = {
      kind: 'deadline_changed',
      playerName: 'Ansel Varga',
      event: EVENT,
      composedAt: NOW,
      typeNotInRequest: false,
      tipOffPassed: false,
      isUrgent: false,
      requestUrl: `${BASE}/backtests/${String(requestId)}`,
    } as const;
    const firstStart = toEpochMs(deadlineGame.scheduledStartAt.getTime());
    const laterStart = toEpochMs(later.scheduledStartAt.getTime());
    expect(secondText.ok && secondText.value.text).toBe(
      renderMessage(
        {
          ...base,
          deadline: await named(later, LATER_DAY),
          previousDeadline: {
            scheduledStartAt: firstStart,
            isStartTimeTbd: deadlineGame.isStartTimeTbd,
          },
        },
        zone,
      ),
    );
    expect(backText.ok && backText.value.text).toBe(
      renderMessage(
        {
          ...base,
          deadline: await named(deadlineGame, DEADLINE_DAY),
          previousDeadline: {
            scheduledStartAt: laterStart,
            isStartTimeTbd: later.isStartTimeTbd,
          },
        },
        zone,
      ),
    );
  });

  it('[CL-TEL-18] [BKT-07] counts a type that the request lists but no longer asks as outside the request, with no previous deadline when no earlier message knew one', async () => {
    await db
      .update(backtestRequestTypes)
      .set({ isRequested: false })
      .where(eq(backtestRequestTypes.backtestRequestId, requestId));
    const event = await referencedEvent();
    const message = await requestMessage('deadline_changed', event.id, deadlineGame.id);
    const expected: DeadlineChangedData = {
      kind: 'deadline_changed',
      playerName: 'Ansel Varga',
      event: EVENT,
      deadline: await named(deadlineGame, DEADLINE_DAY),
      composedAt: NOW,
      previousDeadline: null,
      typeNotInRequest: true,
      tipOffPassed: false,
      isUrgent: false,
      requestUrl: `${BASE}/backtests/${String(requestId)}`,
    };

    const composed = await composeAt(message.id);

    expect(composed.ok && composed.value.text).toBe(renderMessage(expected, zone));
  });

  it('[TEL-06] [CL-TEL-31] refuses as a bug a request and a changed deadline that leave alone without the row of their event', async () => {
    const toDo = await requestMessage('backtest_request_to_do', null);
    const moved = await requestMessage('deadline_changed', null, deadlineGame.id);

    for (const { id } of [toDo, moved]) {
      await expect(composeAt(id)).rejects.toThrow('The event of a message fact is missing.');
    }
  });

  it('[CL-TEL-31] reads no event for a line of a digest, and then says nothing of the type that the request lacks', async () => {
    const toDo = await requestMessage('backtest_request_to_do', null);
    const moved = await requestMessage('deadline_changed', null, deadlineGame.id);
    const [toDoFact, movedFact] = await db
      .select()
      .from(notificationMessageFacts)
      .orderBy(notificationMessageFacts.id);
    assert.ok(toDoFact !== undefined && movedFact !== undefined);

    const composed = await db.transaction(async (tx) => {
      const lineOf = { db: tx, now: NOW, zone, eventIds: [], isDigestLine: true, url: onBase };
      return [
        await composeRequest({ ...lineOf, message: toDo, facts: [toDoFact] }, toDoFact),
        await composeDeadlineChanged({ ...lineOf, message: moved, facts: [movedFact] }, movedFact),
      ];
    }, READ_ONLY);

    expect(composed.map((outcome) => outcome.ok && outcome.value.data)).toMatchObject([
      { kind: 'backtest_request_to_do', event: null },
      { kind: 'deadline_changed', event: null, typeNotInRequest: false },
    ]);
  });

  it('[TEL-10] writes the reminder before the deadline game with its lead time', async () => {
    const message = await requestMessage('deadline_reminder', null, deadlineGame.id);

    const composed = await composeAt(message.id);

    expect(composed).toStrictEqual({
      ok: true,
      value: {
        text: renderMessage(
          {
            kind: 'deadline_reminder',
            playerName: 'Ansel Varga',
            deadline: await named(deadlineGame, DEADLINE_DAY),
            leadHours: await getParam(db, 'notifications.reminderLeadHours'),
            isUrgent: false,
            requestUrl: `${BASE}/backtests/${String(requestId)}`,
          },
          zone,
        ),
        facts: [{ factId: AN_ID, holds: true, hasGameStarted: false }],
      },
    });
  });
});
