import { asc, eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, expectTypeOf, it } from 'vitest';

import {
  alertSheetEvents,
  alertSheetExpectedGames,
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
  taskRuns,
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
// How long before the clock each row was written, in the order of the chronology: the
// source was registered, then its first read collected the first article, from which the
// event, its case and its sheet date; the old message was sent; the second article was
// collected and added to the sheet; the source was withdrawn; the recent message was sent.
const OLD_HOURS = 72;
const REGISTERED_HOURS = 74;
const PLAYERS_ADDED_HOURS = 75;
const PRODUCED_HOURS = 73;
const SOURCE_ADDED_HOURS = 2;
const WITHDRAWN_MINUTES = 90;
const MINUTE_MS = 60_000;

/** The instant `hours` before the clock of the tests. */
const hoursBefore = (hours: number): Date => new Date(AT - hours * HOUR_MS);
// When the three parts, answers and attachments were made: each when its article was collected.
const COLLECTED = [
  hoursBefore(PRODUCED_HOURS),
  hoursBefore(SOURCE_ADDED_HOURS),
  hoursBefore(SOURCE_ADDED_HOURS),
];

/** The row that a read must have given. */
function required<T>(row: T | undefined): T {
  if (row === undefined) {
    throw new Error('the instance wrote no such row');
  }
  return row;
}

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

  it('answers what it wrote, with two paused players and two events named with the key', async () => {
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

  it('writes two instances side by side, each with rows of its own', async () => {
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

  it('writes two articles for the event, one of them also attached to the event of the other player', async () => {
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
        link: 'https://news.example.test/stories/lakeshore-188785e9f1-first',
        firstCollectedAt: hoursBefore(PRODUCED_HOURS),
        retainedPublishedAt: hoursBefore(PRODUCED_HOURS),
      },
      {
        id: written.sharedArticle.id,
        processingStatus: 'attached',
        outletName: 'Lakeshore Dispatch Sports',
        link: 'https://news.example.test/stories/lakeshore-188785e9f1-shared',
        firstCollectedAt: hoursBefore(SOURCE_ADDED_HOURS),
        retainedPublishedAt: hoursBefore(SOURCE_ADDED_HOURS),
      },
    ]);
  });

  it('records each article in the one source of the instance, which saw it once, when it collected it', async () => {
    await ownLot2EventEverywhere.write(db, A);

    const stored = await db.select().from(articles).orderBy(asc(articles.id));
    const sightings = await db
      .select()
      .from(articleSightings)
      .orderBy(asc(articleSightings.articleId));
    expect(sightings.map(({ articleId }) => articleId)).toStrictEqual(stored.map(({ id }) => id));
    expect(sightings.map(({ firstSeenAt }) => firstSeenAt)).toStrictEqual([
      hoursBefore(PRODUCED_HOURS),
      hoursBefore(SOURCE_ADDED_HOURS),
    ]);
    expect(new Set(stored.map(({ firstPressSourceId }) => firstPressSourceId)).size).toBe(1);
  });

  it('writes a press source of its own that no collection reads, withdrawn after its last read, with a feed address of the key', async () => {
    const written = await ownLot2EventEverywhere.write(db, A);
    const other = await ownLot2EventEverywhere.write(db, B);

    const sources = await db.select().from(pressSources).orderBy(asc(pressSources.id));
    expect(sources).toMatchObject([
      {
        outletName: 'Lakeshore Dispatch Sports',
        feedUrl: 'https://feeds.example.test/lakeshore-188785e9f1.xml',
        feedUrlKey: 'https://feeds.example.test/lakeshore-188785e9f1.xml',
        activationStatus: 'withdrawn',
        withdrawnAt: new Date(AT - WITHDRAWN_MINUTES * MINUTE_MS),
        healthStatus: 'working',
        healthStatusChangedAt: hoursBefore(PRODUCED_HOURS),
        firstSuccessfulReadAt: hoursBefore(PRODUCED_HOURS),
        lastSuccessfulReadAt: hoursBefore(SOURCE_ADDED_HOURS),
        lastNewArticleAt: hoursBefore(SOURCE_ADDED_HOURS),
        publicSportsPressAttestedAt: hoursBefore(REGISTERED_HOURS),
        consecutiveFailedRuns: 0,
        failureStreakStartedAt: null,
      },
      { feedUrl: 'https://feeds.example.test/lakeshore-d97933a0b4.xml' },
    ]);
    // It holds the articles of its own instance, and the source of the other one those of that one.
    const byArticle = await db.select().from(articles).orderBy(asc(articles.id));
    expect(byArticle.map(({ id, firstPressSourceId }) => [id, firstPressSourceId])).toStrictEqual([
      [written.firstArticle.id, sources[0]?.id],
      [written.sharedArticle.id, sources[0]?.id],
      [other.firstArticle.id, sources[1]?.id],
      [other.sharedArticle.id, sources[1]?.id],
    ]);
    await expect(db.$count(taskRuns)).resolves.toBe(0);
  });

  it('gives each attachment a part of its article for its player, classified by a model of the chain with the answer attached', async () => {
    const written = await ownLot2EventEverywhere.write(db, A);

    const parts = await db
      .select({
        articleId: articleParts.articleId,
        playerId: articleParts.playerId,
        recognizedAt: articleParts.recognizedAt,
        status: articleParts.status,
        queueEntryKind: articleParts.queueEntryKind,
        queuedAt: articleParts.queuedAt,
      })
      .from(articleParts)
      .orderBy(asc(articleParts.id));
    // Each part is classified, so that it waits in no queue.
    const classified = { status: 'classified', queueEntryKind: null, queuedAt: null } as const;
    const first = hoursBefore(PRODUCED_HOURS);
    const second = hoursBefore(SOURCE_ADDED_HOURS);
    expect(parts).toStrictEqual([
      {
        articleId: written.firstArticle.id,
        playerId: written.player.id,
        recognizedAt: first,
        ...classified,
      },
      {
        articleId: written.sharedArticle.id,
        playerId: written.player.id,
        recognizedAt: second,
        ...classified,
      },
      {
        articleId: written.sharedArticle.id,
        playerId: written.otherPlayer.id,
        recognizedAt: second,
        ...classified,
      },
    ]);
    const results = await db
      .select()
      .from(classificationResults)
      .orderBy(asc(classificationResults.id));
    expect(results.map(({ modelId }) => modelId)).toStrictEqual([
      'workersAi/invented-model-small',
      'workersAi/invented-model-small',
      'workersAi/invented-model-small',
    ]);
    expect(results.map(({ classifiedAt }) => classifiedAt)).toStrictEqual(COLLECTED);
    const facts = await db.select().from(classificationFacts);
    expect(facts).toMatchObject([
      { outcome: 'attached', notRelevantReason: null, detectionConfidence: 88 },
      { outcome: 'attached', notRelevantReason: null, detectionConfidence: 88 },
      { outcome: 'attached', notRelevantReason: null, detectionConfidence: 88 },
    ]);
  });

  it('makes each attachment, one per fact, when the article it attaches was collected', async () => {
    await ownLot2EventEverywhere.write(db, A);

    const attachments = await db
      .select({ attachedAt: articleAttachments.attachedAt })
      .from(articleAttachments)
      .orderBy(asc(articleAttachments.id));
    expect(attachments.map(({ attachedAt }) => attachedAt)).toStrictEqual(COLLECTED);
  });

  it('writes the alert sheet of the event as the pass that recorded it opened it', async () => {
    const written = await ownLot2EventEverywhere.write(db, A);

    const produced = hoursBefore(PRODUCED_HOURS);
    const sheetEvents = await db.select().from(alertSheetEvents);
    expect(sheetEvents).toMatchObject([{ playerEventId: written.event.id, addedAt: produced }]);
    const sections = await db.select().from(alertSheetSections);
    expect(sections).toMatchObject([
      {
        alertSheetId: written.alertSheet.id,
        kind: 'initial',
        addedAt: produced,
        frozenAt: produced,
      },
    ]);
    const snapshots = await db.select().from(alertSheetSnapshots);
    expect(snapshots).toMatchObject([
      { alertSheetSectionId: sections[0]?.id, alertSheetOutcomeId: null, computedAt: produced },
    ]);
    const [sheet] = await db.select().from(alertSheets);
    expect(sheet).toMatchObject({
      id: written.alertSheet.id,
      playerId: written.player.id,
      producedAt: produced,
    });
    // Every production writes the entry of the expected game, here one the schedule does not yet give.
    const expected = await db.select().from(alertSheetExpectedGames);
    expect(expected).toMatchObject([
      {
        alertSheetId: written.alertSheet.id,
        state: 'unknown',
        unknownReason: 'schedule_not_published',
        recordedAt: produced,
      },
    ]);
  });

  it('writes the update that adds the second article as a source of the event, when it was collected', async () => {
    const written = await ownLot2EventEverywhere.write(db, A);

    const sections = await db.select().from(alertSheetSections);
    const updates = await db.select().from(alertSheetUpdates);
    expect(updates).toMatchObject([
      {
        alertSheetId: written.alertSheet.id,
        kind: 'source_added',
        occurredAt: hoursBefore(SOURCE_ADDED_HOURS),
        playerEventId: written.event.id,
        alertSheetSectionId: sections[0]?.id,
        detail: { articleId: written.sharedArticle.id },
      },
    ]);
  });

  it('writes the case of origin tracked of the event, and its tracked case', async () => {
    const written = await ownLot2EventEverywhere.write(db, A);

    const [event] = await db.select().from(events).where(eq(events.id, written.event.id));
    expect(event).toMatchObject({
      playerId: written.player.id,
      origin: 'detected',
      caseId: written.trackedCase.caseId,
      detectionConfidence: 88,
      createdAt: hoursBefore(PRODUCED_HOURS),
      referenceAt: hoursBefore(PRODUCED_HOURS),
    });
    const [other] = await db.select().from(events).where(eq(events.id, written.otherEvent.id));
    expect(other).toMatchObject({
      playerId: written.otherPlayer.id,
      origin: 'detected',
      caseId: null,
      createdAt: hoursBefore(SOURCE_ADDED_HOURS),
      referenceAt: hoursBefore(SOURCE_ADDED_HOURS),
    });
    const [row] = await db.select().from(cases).where(eq(cases.id, written.trackedCase.caseId));
    expect(row).toMatchObject({
      playerId: written.player.id,
      origin: 'tracked',
      status: 'awaiting_game',
      createdAt: hoursBefore(PRODUCED_HOURS),
      referenceInstantAt: hoursBefore(PRODUCED_HOURS),
      computedAt: hoursBefore(PRODUCED_HOURS),
    });
    const tracked = await db.select().from(trackedCases);
    expect(tracked).toMatchObject([
      { id: written.trackedCase.id, caseId: written.trackedCase.caseId },
    ]);
  });

  it('writes two sent messages, the alert sent 72 hours before the clock and the alert update an hour before', async () => {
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

  it('names the event in each message, with the alert as the fact of the sheet and the alert update as the fact of its update', async () => {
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

  it('orders the rows as the app writes them: the players, the source, the articles and the event, then the sheet, the alert, the second article and its update, the alert update', async () => {
    const written = await ownLot2EventEverywhere.write(db, A);

    const players = await db.select().from(followedPlayers);
    const [source] = await db.select().from(pressSources);
    const [first, shared] = await db.select().from(articles).orderBy(asc(articles.id));
    const [event] = await db.select().from(events).where(eq(events.id, written.event.id));
    const [other] = await db.select().from(events).where(eq(events.id, written.otherEvent.id));
    const [sheet] = await db.select().from(alertSheets);
    const [update] = await db.select().from(alertSheetUpdates);
    const [alert, alertUpdate] = await db
      .select()
      .from(notificationMessages)
      .orderBy(asc(notificationMessages.id));
    const at = {
      playerAdded: Math.max(...players.map(({ addedAt }) => addedAt.getTime())),
      sourceRegistered: required(source).publicSportsPressAttestedAt.getTime(),
      firstArticle: required(first).firstCollectedAt.getTime(),
      event: required(event).createdAt.getTime(),
      sheet: required(sheet).producedAt.getTime(),
      alert: required(alert).createdAt.getTime(),
      secondArticle: required(shared).firstCollectedAt.getTime(),
      otherEvent: required(other).createdAt.getTime(),
      update: required(update).occurredAt.getTime(),
      alertUpdate: required(alertUpdate).createdAt.getTime(),
    };
    // Each row is not earlier than the one before it.
    const instants = Object.values(at);
    expect(instants).toStrictEqual(instants.toSorted((x, y) => x - y));
    // Both players were followed 75 hours before the clock, the hour before the source was registered.
    expect(players.map(({ addedAt }) => addedAt)).toStrictEqual([
      hoursBefore(PLAYERS_ADDED_HOURS),
      hoursBefore(PLAYERS_ADDED_HOURS),
    ]);
    // The alert follows its sheet, and the alert update the update it reports, strictly.
    expect(at.alert).toBeGreaterThan(at.sheet);
    expect(at.alertUpdate).toBeGreaterThan(at.update);
  });

  it('writes no link of the Telegram chat, and leaves the one that the installation holds as it is', async () => {
    await ownLot2EventEverywhere.write(db, A);
    await expect(db.$count(telegramLinks)).resolves.toBe(0);

    await insertTelegramLink(db, { overrides: { chatId: 700_000_042 } });
    await ownLot2EventEverywhere.write(db, B);

    const links = await db.select().from(telegramLinks);
    expect(links).toMatchObject([{ id: 1, status: 'linked', chatId: 700_000_042 }]);
  });
});
