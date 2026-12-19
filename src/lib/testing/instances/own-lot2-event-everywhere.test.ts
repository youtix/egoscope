import { asc, eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, expectTypeOf, it } from 'vitest';

import {
  alertSheetEvents,
  alertSheets,
  alertSheetSections,
  alertSheetSnapshots,
  alertSheetUpdates,
  articleAttachments,
  articleParts,
  articles,
  articleSightings,
  cases,
  classificationFacts,
  classificationResults,
  createTestDatabase,
  events,
  followedPlayers,
  notificationMessageEvents,
  notificationMessageFacts,
  notificationMessages,
  pressSources,
  telegramLinks,
  trackedCases,
} from '@/lib/db';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { insertTelegramLink } from '../factories/notifications';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { ownLot2EventEverywhere } from './own-lot2-event-everywhere';

import type { JsonValue } from '../instance-scenario';
import type { OwnLot2EventEverywhere } from './own-lot2-event-everywhere';
import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
// The keys of two instances, as two tests would have them.
const A = '188785e9f1';
const B = 'd97933a0b4';
const AN_ID: unknown = expect.any(Number);
const A_UUID: unknown = expect.any(String);
const HOUR_MS = 3_600_000;
// How long Telegram lets the app delete a message after it was sent (CL-TEL-09).
const DELETABLE_HOURS = 48;
// How long before the clock the old message was sent.
const OLD_HOURS = 72;

/** The articles attached to the event, by title, oldest first. */
async function attachedTo(db: Database, eventId: number): Promise<readonly string[]> {
  const rows = await db
    .select({ title: articles.title })
    .from(articleAttachments)
    .innerJoin(articles, eq(articles.id, articleAttachments.articleId))
    .where(eq(articleAttachments.playerEventId, eventId))
    .orderBy(asc(articles.id));
  return rows.map(({ title }) => title);
}

/** The events that the message designates, by their identifiers. */
async function eventsOfMessage(db: Database, messageId: number): Promise<readonly number[]> {
  const rows = await db
    .select({ id: notificationMessageEvents.playerEventId })
    .from(notificationMessageEvents)
    .where(eq(notificationMessageEvents.messageId, messageId));
  return rows.map(({ id }) => id);
}

describe('ownLot2EventEverywhere', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(AT));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it('answers a value that JSON writes as it is', () => {
    expectTypeOf<OwnLot2EventEverywhere>().toExtend<JsonValue>();
    expectTypeOf(
      ownLot2EventEverywhere.write,
    ).returns.resolves.toEqualTypeOf<OwnLot2EventEverywhere>();
  });

  it('[TRV-76] answers what it wrote, with two paused players and two events named with the key', async () => {
    const written = await ownLot2EventEverywhere.write(db, A);

    expect(written).toStrictEqual({
      player: { id: A_UUID, name: 'Dorian Vale 188785e9f1', status: 'paused' },
      otherPlayer: { id: A_UUID, name: 'Marek Quill 188785e9f1', status: 'paused' },
      event: { id: AN_ID, description: 'Every outlet covered Dorian Vale 188785e9f1.' },
      otherEvent: { id: AN_ID, description: 'Several outlets covered Marek Quill 188785e9f1.' },
      firstArticle: {
        id: AN_ID,
        title: 'Harbor City guard in the news, first report, instance 188785e9f1',
      },
      sharedArticle: {
        id: AN_ID,
        title: 'Harbor City guard in the news, shared report, instance 188785e9f1',
      },
      alertSheet: { id: AN_ID },
      trackedCase: { id: AN_ID, caseId: AN_ID },
      oldMessage: { id: AN_ID, telegramMessageId: Number.parseInt(A, 16) },
      recentMessage: { id: AN_ID, telegramMessageId: Number.parseInt(A, 16) + 1 },
    });
    const players = await db
      .select({ id: followedPlayers.id, status: followedPlayers.status })
      .from(followedPlayers)
      .where(inArray(followedPlayers.id, [written.player.id, written.otherPlayer.id]));
    expect(players.map(({ status }) => status)).toStrictEqual(['paused', 'paused']);
    expect(written.player.id).not.toBe(written.otherPlayer.id);
  });

  it('says whether the instance of a key is written, whatever other instances there are', async () => {
    await expect(ownLot2EventEverywhere.exists(db, A)).resolves.toBe(false);

    await ownLot2EventEverywhere.write(db, A);

    await expect(ownLot2EventEverywhere.exists(db, A)).resolves.toBe(true);
    await expect(ownLot2EventEverywhere.exists(db, B)).resolves.toBe(false);
  });

  it('[TRV-76] writes two instances side by side, each with rows of its own', async () => {
    const first = await ownLot2EventEverywhere.write(db, A);
    const second = await ownLot2EventEverywhere.write(db, B);

    expect(
      new Set([first.event.id, second.event.id, first.otherEvent.id, second.otherEvent.id]).size,
    ).toBe(4);
    const counts = {
      sources: await db.$count(pressSources),
      articles: await db.$count(articles),
      sheets: await db.$count(alertSheets),
      trackedCases: await db.$count(trackedCases),
      messages: await db.$count(notificationMessages),
    };
    expect(counts).toStrictEqual({
      sources: 2,
      articles: 4,
      sheets: 2,
      trackedCases: 2,
      messages: 4,
    });
    await expect(attachedTo(db, first.event.id)).resolves.toStrictEqual([
      first.firstArticle.title,
      first.sharedArticle.title,
    ]);
  });

  it('[TRV-76] writes two articles for the event, one of them also attached to the event of the other player', async () => {
    const written = await ownLot2EventEverywhere.write(db, A);

    await expect(attachedTo(db, written.event.id)).resolves.toStrictEqual([
      written.firstArticle.title,
      written.sharedArticle.title,
    ]);
    await expect(attachedTo(db, written.otherEvent.id)).resolves.toStrictEqual([
      written.sharedArticle.title,
    ]);
    const stored = await db.select().from(articles).orderBy(asc(articles.id));
    expect(stored).toMatchObject([
      {
        id: written.firstArticle.id,
        processingStatus: 'attached',
        outletName: 'Lakeshore Dispatch Sports',
      },
      {
        id: written.sharedArticle.id,
        processingStatus: 'attached',
        outletName: 'Lakeshore Dispatch Sports',
      },
    ]);
    // Both articles were first recorded by the one source of the instance, which saw each of them once.
    const sightings = await db
      .select()
      .from(articleSightings)
      .orderBy(asc(articleSightings.articleId));
    expect(sightings.map(({ articleId }) => articleId)).toStrictEqual(stored.map(({ id }) => id));
    expect(new Set(stored.map(({ firstPressSourceId }) => firstPressSourceId)).size).toBe(1);
  });

  it('[TRV-76] gives each attachment a part of its article for its player, classified by a model of the chain with the answer attached', async () => {
    const written = await ownLot2EventEverywhere.write(db, A);

    const parts = await db
      .select({
        articleId: articleParts.articleId,
        playerId: articleParts.playerId,
        status: articleParts.status,
        queueEntryKind: articleParts.queueEntryKind,
        queuedAt: articleParts.queuedAt,
      })
      .from(articleParts)
      .orderBy(asc(articleParts.id));
    // Each part is classified, so that it waits in no queue.
    const classified = { status: 'classified', queueEntryKind: null, queuedAt: null } as const;
    expect(parts).toStrictEqual([
      { articleId: written.firstArticle.id, playerId: written.player.id, ...classified },
      { articleId: written.sharedArticle.id, playerId: written.player.id, ...classified },
      { articleId: written.sharedArticle.id, playerId: written.otherPlayer.id, ...classified },
    ]);
    const results = await db.select().from(classificationResults);
    expect(results.map(({ modelId }) => modelId)).toStrictEqual([
      'workersAi/invented-model-small',
      'workersAi/invented-model-small',
      'workersAi/invented-model-small',
    ]);
    const facts = await db.select().from(classificationFacts);
    expect(facts).toMatchObject([
      { outcome: 'attached', notRelevantReason: null, detectionConfidence: 88 },
      { outcome: 'attached', notRelevantReason: null, detectionConfidence: 88 },
      { outcome: 'attached', notRelevantReason: null, detectionConfidence: 88 },
    ]);
    // One attachment per fact: the three of the two articles.
    await expect(db.$count(articleAttachments)).resolves.toBe(3);
  });

  it('[TRV-76] writes the alert sheet of the event with it as its only event, in a section and an update of the journal', async () => {
    const written = await ownLot2EventEverywhere.write(db, A);

    const sheetEvents = await db.select().from(alertSheetEvents);
    expect(sheetEvents).toMatchObject([{ playerEventId: written.event.id }]);
    const sections = await db.select().from(alertSheetSections);
    expect(sections).toMatchObject([{ alertSheetId: written.alertSheet.id }]);
    const snapshots = await db.select().from(alertSheetSnapshots);
    expect(snapshots).toMatchObject([
      { alertSheetSectionId: sections[0]?.id, alertSheetOutcomeId: null },
    ]);
    const [sheet] = await db.select().from(alertSheets);
    expect(sheet).toMatchObject({ id: written.alertSheet.id, playerId: written.player.id });
    const updates = await db.select().from(alertSheetUpdates);
    expect(updates).toMatchObject([
      {
        alertSheetId: written.alertSheet.id,
        kind: 'event_added',
        playerEventId: written.event.id,
        alertSheetSectionId: sections[0]?.id,
      },
    ]);
  });

  it('[TRV-76] writes the case of origin tracked of the event, and its tracked case', async () => {
    const written = await ownLot2EventEverywhere.write(db, A);

    const [event] = await db.select().from(events).where(eq(events.id, written.event.id));
    expect(event).toMatchObject({
      playerId: written.player.id,
      origin: 'detected',
      caseId: written.trackedCase.caseId,
      detectionConfidence: 88,
      createdAt: new Date(AT),
      referenceAt: new Date(AT),
    });
    const [other] = await db.select().from(events).where(eq(events.id, written.otherEvent.id));
    expect(other).toMatchObject({
      playerId: written.otherPlayer.id,
      origin: 'detected',
      caseId: null,
      createdAt: new Date(AT),
    });
    const [row] = await db.select().from(cases).where(eq(cases.id, written.trackedCase.caseId));
    expect(row).toMatchObject({
      playerId: written.player.id,
      origin: 'tracked',
      status: 'awaiting_game',
    });
    const tracked = await db.select().from(trackedCases);
    expect(tracked).toMatchObject([
      { id: written.trackedCase.id, caseId: written.trackedCase.caseId },
    ]);
  });

  it('[TRV-76] writes two sent messages, the alert sent 72 hours before the clock and the alert update an hour before', async () => {
    const written = await ownLot2EventEverywhere.write(db, A);

    const messages = await db
      .select()
      .from(notificationMessages)
      .orderBy(asc(notificationMessages.id));
    expect(messages).toMatchObject([
      {
        id: written.oldMessage.id,
        kind: 'alert',
        status: 'sent',
        playerId: written.player.id,
        createdAt: new Date(AT - OLD_HOURS * HOUR_MS),
        sentAt: new Date(AT - OLD_HOURS * HOUR_MS),
        chatId: 700_000_001,
        telegramMessageId: written.oldMessage.telegramMessageId,
        text: 'A sensitive event of Dorian Vale 188785e9f1 is on its alert sheet.',
      },
      {
        id: written.recentMessage.id,
        kind: 'alert_update',
        status: 'sent',
        playerId: written.player.id,
        createdAt: new Date(AT - HOUR_MS),
        sentAt: new Date(AT - HOUR_MS),
        chatId: 700_000_001,
        telegramMessageId: written.recentMessage.telegramMessageId,
      },
    ]);
    // Only the first is past the 48 hours in which Telegram lets the app delete a message.
    const [old, recent] = messages.map(({ sentAt }) => (AT - (sentAt?.getTime() ?? AT)) / HOUR_MS);
    expect(old).toBeGreaterThan(DELETABLE_HOURS);
    expect(recent).toBeLessThan(DELETABLE_HOURS);
  });

  it('[TRV-76] names the event in each message, with the alert as the fact of the sheet and the alert update as the fact of its update', async () => {
    const written = await ownLot2EventEverywhere.write(db, A);

    await expect(eventsOfMessage(db, written.oldMessage.id)).resolves.toStrictEqual([
      written.event.id,
    ]);
    await expect(eventsOfMessage(db, written.recentMessage.id)).resolves.toStrictEqual([
      written.event.id,
    ]);
    const facts = await db
      .select()
      .from(notificationMessageFacts)
      .orderBy(asc(notificationMessageFacts.messageId));
    expect(facts).toMatchObject([
      {
        messageId: written.oldMessage.id,
        messageKind: 'alert',
        alertSheetId: written.alertSheet.id,
      },
      {
        messageId: written.recentMessage.id,
        messageKind: 'alert_update',
        alertSheetUpdateId: expect.any(Number) as unknown,
      },
    ]);
  });

  it('[TRV-76] writes no link of the Telegram chat, and leaves the one that the installation holds as it is', async () => {
    await ownLot2EventEverywhere.write(db, A);
    await expect(db.$count(telegramLinks)).resolves.toBe(0);

    await insertTelegramLink(db, { overrides: { chatId: 700_000_042 } });
    await ownLot2EventEverywhere.write(db, B);

    const links = await db.select().from(telegramLinks);
    expect(links).toMatchObject([{ id: 1, status: 'linked', chatId: 700_000_042 }]);
  });
});
