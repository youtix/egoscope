import { createHash } from 'node:crypto';

import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  alertSheetEvents,
  alertSheetExpectedGames,
  alertSheetSections,
  alertSheetSnapshots,
  articleAttachments,
  articles,
  backtestRequests,
  createTestDatabase,
  games,
  notificationMessageEvents,
  notificationMessageFacts,
  notificationMessages,
} from '@/lib/db';
import { open } from '@/lib/incidents';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { insertDetectedEvent } from './events';
import { insertLeagueSeason } from './games';
import {
  insertAlertMessage,
  insertLinkCode,
  insertMessageEvent,
  insertMessageFact,
  insertNotificationDailyCount,
  insertNotificationMessage,
  insertRequestMessage,
  insertTelegramLink,
} from './notifications';
import { insertPlayer } from './players';
import { insertEventType } from './taxonomy';
import { teamOneGameOn } from './tracking';

import type { Database } from '@/lib/db';

const NOW_MS = Date.UTC(2026, 10, 26, 15);
const VALIDITY_MS = 15 * 60_000;
const now = new Date(NOW_MS);
const sha256 = (code: string) => new Uint8Array(createHash('sha256').update(code).digest());
// Any identifier the database gave a row.
const AN_ID: unknown = expect.any(Number);
/** The designation of an event with the article that is its reference source. */
const referenced = (eventId: number) => [
  { eventId, isReference: true, status: 'attached', publishedAt: now },
];

describe('the notifications factories', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(toEpochMs(NOW_MS)));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it('writes the link, linked now to an invented private chat, or as told', async () => {
    expect(await insertTelegramLink(db)).toMatchObject({
      id: 1,
      status: 'linked',
      statusChangedAt: now,
      chatId: 700_000_001,
      linkedAt: now,
      lastSuccessfulSendAt: null,
      inboundMode: 'webhook',
      rowVersion: 1,
    });
  });

  it('writes the link in the state it is told', async () => {
    const link = await insertTelegramLink(db, {
      overrides: { status: 'not_linked', chatId: null, linkedAt: null, inboundMode: 'polling' },
    });

    expect(link).toMatchObject({ status: 'not_linked', chatId: null, inboundMode: 'polling' });
  });

  it('writes a code issued now, valid 15 minutes, storing only the SHA-256 of its value', async () => {
    const first = await insertLinkCode(db);
    const second = await insertLinkCode(db, {
      code: 'another-code',
      overrides: { usedAt: now },
    });

    expect(first).toStrictEqual({
      id: first.id,
      codeSha256: sha256('Factory-Link-Code-0000000000000000000000000'),
      createdAt: now,
      expiresAt: new Date(NOW_MS + VALIDITY_MS),
      usedAt: null,
    });
    expect(second).toMatchObject({ codeSha256: sha256('another-code'), usedAt: now });
  });

  it('writes a test message created now, to send, or the message it is told', async () => {
    const test = await insertNotificationMessage(db);
    const alert = await insertNotificationMessage(db, {
      overrides: { kind: 'alert', status: 'deferred', isUrgent: true },
    });

    expect(test).toMatchObject({
      kind: 'test_message',
      status: 'to_send',
      isUrgent: false,
      createdAt: now,
      sentAt: null,
      text: null,
    });
    expect(alert).toMatchObject({ kind: 'alert', status: 'deferred', isUrgent: true });
  });

  it('writes the fact of a message, of its kind, and the events it designates', async () => {
    const incidentId = await db.transaction(async (tx) =>
      open(tx, { kind: 'telegram_link_broken' }),
    );
    const message = await insertNotificationMessage(db, { overrides: { kind: 'incident_start' } });
    const player = await insertPlayer(db);
    await insertEventType(db);
    const event = await insertDetectedEvent(db, { playerId: player.id });

    const fact = await insertMessageFact(db, { message, overrides: { incidentId } });
    const designated = await insertMessageEvent(db, {
      messageId: message.id,
      playerEventId: event.id,
    });

    expect(fact).toMatchObject({
      messageId: message.id,
      messageKind: 'incident_start',
      incidentId,
      caseId: null,
    });
    expect(designated).toStrictEqual({
      id: designated.id,
      messageId: message.id,
      playerEventId: event.id,
    });
  });

  it("writes a day's sent count, none unless told", async () => {
    const day = toIsoDate('2026-11-26');

    expect(await insertNotificationDailyCount(db, { capDay: day })).toMatchObject({
      capDay: day,
      sentCount: 0,
    });
    expect(
      await insertNotificationDailyCount(db, {
        capDay: toIsoDate('2026-11-25'),
        overrides: { sentCount: 12 },
      }),
    ).toMatchObject({ sentCount: 12 });
  });

  /** The message, its facts, the events it designates and the reference article of each. */
  const worldOf = async (messageId: number) => ({
    messages: await db
      .select()
      .from(notificationMessages)
      .where(eq(notificationMessages.id, messageId)),
    facts: await db
      .select({
        messageKind: notificationMessageFacts.messageKind,
        backtestRequestId: notificationMessageFacts.backtestRequestId,
        alertSheetId: notificationMessageFacts.alertSheetId,
      })
      .from(notificationMessageFacts)
      .where(eq(notificationMessageFacts.messageId, messageId)),
    events: await db
      .select({
        eventId: notificationMessageEvents.playerEventId,
        isReference: articleAttachments.isReference,
        status: articles.processingStatus,
        publishedAt: articles.retainedPublishedAt,
      })
      .from(notificationMessageEvents)
      .innerJoin(
        articleAttachments,
        eq(articleAttachments.playerEventId, notificationMessageEvents.playerEventId),
      )
      .innerJoin(articles, eq(articles.id, articleAttachments.articleId))
      .where(eq(notificationMessageEvents.messageId, messageId)),
  });

  /** Two followed players, the type of their media storms and a game of the league. */
  const twoPlayersAndAGame = async () => {
    await insertEventType(db);
    await insertLeagueSeason(db, '2026-27');
    const { gameId, scheduledStartAt } = await teamOneGameOn(db, '2026-11-10');
    const first = await insertPlayer(db);
    const second = await insertPlayer(db, { source: 'p02' });
    return { first, second, gameId, scheduledStartAt };
  };

  it("writes a request message that leaves alone, with its event, its source and the player's request made now", async () => {
    const { first } = await twoPlayersAndAGame();

    const { message, request, event } = await insertRequestMessage(db, { playerId: first.id });

    expect([message, request, event]).toMatchObject([
      {
        kind: 'backtest_request_to_do',
        status: 'to_send',
        playerId: first.id,
        gameId: null,
        isUrgent: false,
        createdAt: now,
      },
      { playerId: first.id, status: 'to_do', createdAt: now },
      { playerId: first.id, eventTypeId: 'media-storm' },
    ]);
    expect(await db.select().from(backtestRequests)).toStrictEqual([request]);
    expect(await worldOf(message.id)).toStrictEqual({
      messages: [message],
      facts: [
        {
          messageKind: 'backtest_request_to_do',
          backtestRequestId: request.id,
          alertSheetId: null,
        },
      ],
      events: referenced(event.id),
    });
  });

  it('writes a request message for the game and with the columns it is told', async () => {
    const { second, gameId } = await twoPlayersAndAGame();

    const { message } = await insertRequestMessage(db, {
      playerId: second.id,
      gameId,
      overrides: { isUrgent: true },
    });

    expect(message).toMatchObject({ playerId: second.id, gameId, isUrgent: true });
  });

  /** The sheet's section, its snapshots, its events and its expected game. */
  const sheetOf = async (alertSheetId: number) => {
    const [row] = await db
      .select()
      .from(alertSheetSections)
      .where(eq(alertSheetSections.alertSheetId, alertSheetId));
    const sectionId = row?.id ?? 0;
    return {
      section: { kind: row?.kind, profileState: row?.profileState, frozenAt: row?.frozenAt },
      snapshots: await db
        .select({ sectionId: alertSheetSnapshots.alertSheetSectionId })
        .from(alertSheetSnapshots)
        .where(eq(alertSheetSnapshots.alertSheetSectionId, sectionId)),
      events: await db
        .select({ eventId: alertSheetEvents.playerEventId })
        .from(alertSheetEvents)
        .where(eq(alertSheetEvents.alertSheetSectionId, sectionId)),
      expected: await db
        .select({
          state: alertSheetExpectedGames.state,
          gameId: alertSheetExpectedGames.gameId,
          startAt: alertSheetExpectedGames.scheduledStartAt,
        })
        .from(alertSheetExpectedGames)
        .where(eq(alertSheetExpectedGames.alertSheetId, alertSheetId)),
    };
  };

  it('writes an alert message with its sheet, frozen and on time, at the start of its game, unless told', async () => {
    const { first, gameId, scheduledStartAt } = await twoPlayersAndAGame();

    const { message, sheet, event } = await insertAlertMessage(db, { playerId: first.id, gameId });

    expect([message, sheet]).toMatchObject([
      { kind: 'alert', playerId: first.id, gameId, isUrgent: false, createdAt: now },
      { playerId: first.id, status: 'open', isLate: false },
    ]);
    expect(await sheetOf(sheet.id)).toStrictEqual({
      section: { kind: 'initial', profileState: 'frozen', frozenAt: now },
      snapshots: [{ sectionId: AN_ID }],
      events: [{ eventId: event.id }],
      expected: [{ state: 'current', gameId, startAt: new Date(scheduledStartAt) }],
    });
    expect(await worldOf(message.id)).toStrictEqual({
      messages: [message],
      facts: [{ messageKind: 'alert', backtestRequestId: null, alertSheetId: sheet.id }],
      events: referenced(event.id),
    });
  });

  it('writes a late alert message, its profile pending and its expected start replaced, when told, the game left as it is', async () => {
    const { second, gameId, scheduledStartAt } = await twoPlayersAndAGame();
    const startsAt = toEpochMs(NOW_MS - VALIDITY_MS);

    const { message, sheet, event } = await insertAlertMessage(db, {
      playerId: second.id,
      gameId,
      isLate: true,
      startsAt,
      isProfilePending: true,
      overrides: { isUrgent: true },
    });

    expect([message, sheet]).toMatchObject([
      { playerId: second.id, isUrgent: true },
      { isLate: true },
    ]);
    expect(await sheetOf(sheet.id)).toStrictEqual({
      section: { kind: 'initial', profileState: 'pending', frozenAt: null },
      snapshots: [],
      events: [{ eventId: event.id }],
      expected: [{ state: 'current', gameId, startAt: new Date(startsAt) }],
    });
    const [game] = await db.select().from(games).where(eq(games.id, gameId));
    expect(game?.scheduledStartAt).toStrictEqual(new Date(scheduledStartAt));
  });
});
