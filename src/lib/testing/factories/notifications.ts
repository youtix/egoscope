import { createHash } from 'node:crypto';

import {
  notificationDailyCounts,
  notificationMessageEvents,
  notificationMessageFacts,
  notificationMessages,
  telegramLinkCodes,
  telegramLinks,
} from '@/lib/db';
import { now } from '@/lib/time';

import { firstRow } from '../rows';
import {
  insertAlertSheet,
  insertExpectedGame,
  insertSheetEvent,
  insertSheetSection,
  insertSheetSnapshot,
} from './alerts';
import { insertRequest } from './backtests';
import { insertArticle, insertPressSource } from './collection';
import {
  insertArticleAttachment,
  insertArticlePart,
  insertClassificationFact,
  insertClassificationResult,
} from './detection';
import { insertDetectedEvent } from './events';

import type { Database } from '@/lib/db';
import type { EpochMs, IsoDate } from '@/lib/time';
import type { InferInsertModel, InferSelectModel, Table } from 'drizzle-orm';

/** A row of a notifications table, as the database holds it. */
type NotificationsRow<T extends Table> = InferSelectModel<T>;

/** What a notifications factory takes besides its parents: the columns to write otherwise. */
export type NotificationsFactoryOptions<T extends Table> = Readonly<{
  overrides?: Partial<InferInsertModel<T>>;
}>;

// The invented private chat that the link names unless told otherwise.
const CHAT_ID = 700_000_001;
// The code whose digest a link code stores unless told otherwise: 43 base64url characters.
const LINK_CODE = 'Factory-Link-Code-0000000000000000000000000';
// The default validity of a code, 15 minutes (`notifications.linkCodeValidityMinutes`, TEL-29).
const CODE_VALIDITY_MS = 900_000;
// The model's confidence in the detection that attaches the article to its event.
const ATTACHING_CONFIDENCE = 85;

/** The instant of the clock, as a column takes it. */
const nowDate = (): Date => new Date(now());

/**
 * Writes the link row, linked now to an invented private chat (TEL-29, TEL-32);
 * `overrides` replaces any column, the status included.
 */
export async function insertTelegramLink(
  db: Database,
  { overrides = {} }: NotificationsFactoryOptions<typeof telegramLinks> = {},
): Promise<NotificationsRow<typeof telegramLinks>> {
  const rows = await db
    .insert(telegramLinks)
    .values({
      status: 'linked',
      statusChangedAt: nowDate(),
      chatId: CHAT_ID,
      linkedAt: nowDate(),
      ...overrides,
    })
    .returning();
  return firstRow(rows, 'the Telegram link written');
}

/**
 * Writes a link code issued now, unused, valid 15 minutes, of which only the SHA-256 of
 * `code` is stored (TEL-29, CL-TEL-23); `overrides` replaces any column.
 */
export async function insertLinkCode(
  db: Database,
  {
    code = LINK_CODE,
    overrides = {},
  }: NotificationsFactoryOptions<typeof telegramLinkCodes> & Readonly<{ code?: string }> = {},
): Promise<NotificationsRow<typeof telegramLinkCodes>> {
  const rows = await db
    .insert(telegramLinkCodes)
    .values({
      codeSha256: createHash('sha256').update(code).digest(),
      createdAt: nowDate(),
      expiresAt: new Date(now() + CODE_VALIDITY_MS),
      ...overrides,
    })
    .returning();
  return firstRow(rows, 'the link code written');
}

/**
 * Writes a test message created now, to send (TEL-33, CL-TEL-19); `overrides` replaces any
 * column, its kind and status included.
 */
export async function insertNotificationMessage(
  db: Database,
  { overrides = {} }: NotificationsFactoryOptions<typeof notificationMessages> = {},
): Promise<NotificationsRow<typeof notificationMessages>> {
  const rows = await db
    .insert(notificationMessages)
    .values({ kind: 'test_message', createdAt: nowDate(), ...overrides })
    .returning();
  return firstRow(rows, 'the notification message written');
}

/**
 * Writes the fact of `message`, of its kind, about the subject that `overrides` names,
 * exactly one of them (TEL-02, CL-TEL-05).
 */
export async function insertMessageFact(
  db: Database,
  {
    message,
    overrides = {},
  }: NotificationsFactoryOptions<typeof notificationMessageFacts> &
    Readonly<{
      message: Readonly<{
        id: number;
        kind: NotificationsRow<typeof notificationMessages>['kind'];
      }>;
    }>,
): Promise<NotificationsRow<typeof notificationMessageFacts>> {
  const rows = await db
    .insert(notificationMessageFacts)
    .values({ messageId: message.id, messageKind: message.kind, ...overrides })
    .returning();
  return firstRow(rows, 'the message fact written');
}

/** Writes the event `playerEventId` that the message `messageId` designates (TEL-06, TEL-38). */
export async function insertMessageEvent(
  db: Database,
  { messageId, playerEventId }: Readonly<{ messageId: number; playerEventId: number }>,
): Promise<NotificationsRow<typeof notificationMessageEvents>> {
  const rows = await db
    .insert(notificationMessageEvents)
    .values({ messageId, playerEventId })
    .returning();
  return firstRow(rows, 'the message event written');
}

/**
 * Writes the count of the messages sent on the owner's day `capDay` that count toward the
 * cap, none unless `overrides` sets it (TEL-22, CL-TEL-07).
 */
export async function insertNotificationDailyCount(
  db: Database,
  {
    capDay,
    overrides = {},
  }: NotificationsFactoryOptions<typeof notificationDailyCounts> & Readonly<{ capDay: IsoDate }>,
): Promise<NotificationsRow<typeof notificationDailyCounts>> {
  const rows = await db
    .insert(notificationDailyCounts)
    .values({ capDay, ...overrides })
    .returning();
  return firstRow(rows, 'the daily count written');
}

/**
 * Writes a detected media storm of the player, attached to the article that is its reference
 * source, so that a message can designate it (TEL-06, DET-30).
 */
async function insertReferencedEvent(db: Database, playerId: string) {
  const event = await insertDetectedEvent(db, { playerId });
  const { id: pressSourceId } = await insertPressSource(db);
  const article = await insertArticle(db, {
    pressSourceId,
    overrides: { processingStatus: 'attached' },
  });
  const part = await insertArticlePart(db, {
    articleId: article.id,
    playerId,
    overrides: { status: 'classified', queueEntryKind: null, queuedAt: null },
  });
  const result = await insertClassificationResult(db, { articlePartId: part.id });
  const fact = await insertClassificationFact(db, {
    classificationResultId: result.id,
    overrides: {
      outcome: 'attached',
      notRelevantReason: null,
      detectionConfidence: ATTACHING_CONFIDENCE,
    },
  });
  await insertArticleAttachment(db, {
    articleId: article.id,
    playerEventId: event.id,
    classificationFactId: fact.id,
    overrides: { isReference: true },
  });
  return event;
}

/** The rows that a message with its world returns: its own, and the event it designates. */
type MessageWorld = Readonly<{
  message: NotificationsRow<typeof notificationMessages>;
  event: Awaited<ReturnType<typeof insertDetectedEvent>>;
}>;

/**
 * Writes a request message that leaves alone, with its world (TEL-02, TEL-06, TEL-09): a
 * detected media storm of the player with its reference article, the player's request, made
 * now, the message of kind `backtest_request_to_do` for the game `gameId`, none unless told,
 * its fact and its event row; `overrides` replaces any column of the message. The caller has
 * written the player and the type of the media storm. The game has started for a message
 * composed at or after the start of `gameId`. A player has one request to do at most: call
 * it once per player.
 */
export async function insertRequestMessage(
  db: Database,
  {
    playerId,
    gameId = null,
    overrides = {},
  }: NotificationsFactoryOptions<typeof notificationMessages> &
    Readonly<{ playerId: string; gameId?: number | null }>,
): Promise<MessageWorld & Readonly<{ request: Awaited<ReturnType<typeof insertRequest>> }>> {
  const event = await insertReferencedEvent(db, playerId);
  const request = await insertRequest(db, { playerId, overrides: { createdAt: nowDate() } });
  const message = await insertNotificationMessage(db, {
    overrides: { kind: 'backtest_request_to_do', playerId, gameId, ...overrides },
  });
  await insertMessageFact(db, { message, overrides: { backtestRequestId: request.id } });
  await insertMessageEvent(db, { messageId: message.id, playerEventId: event.id });
  return { message, request, event };
}

/** What `insertAlertMessage` takes: the player, the game expected and the sheet's state. */
type AlertMessageOptions = NotificationsFactoryOptions<typeof notificationMessages> &
  Readonly<{
    playerId: string;
    gameId: number;
    isLate?: boolean;
    startsAt?: EpochMs;
    isProfilePending?: boolean;
  }>;

/** Writes the initial section of the sheet on the event, its profile frozen unless pending. */
async function insertAlertSection(
  db: Database,
  {
    alertSheetId,
    playerEventId,
    isProfilePending,
  }: Readonly<{ alertSheetId: number; playerEventId: number; isProfilePending: boolean }>,
): Promise<void> {
  const { id: sectionId } = await insertSheetSection(db, {
    alertSheetId,
    overrides: isProfilePending ? { profileState: 'pending', frozenAt: null } : {},
  });
  if (!isProfilePending) {
    await insertSheetSnapshot(db, { owner: { sectionId } });
  }
  await insertSheetEvent(db, { sectionId, playerEventId });
}

/**
 * Writes an alert message with its world (TEL-02, TEL-06, TEL-11): a detected media storm of
 * the player with its reference article, an open sheet, late as `isLate` says, its initial
 * section with its frozen snapshot and the event on it, its current expected game `gameId`,
 * the message of kind `alert`, its fact and its event row; `overrides` replaces any column of
 * the message. The caller has written the player and the type of the media storm.
 * `startsAt` replaces the start that the expected game records: at or before the instant of
 * the composition, the game has started. With `isProfilePending`, the section is `pending`,
 * without snapshot. `startsAt` leaves the row of the game as it is, on which the urgency is
 * judged: a test of the quiet hours changes `games.scheduled_start_at` before the call, and
 * leaves `startsAt` out. A grouped message has no event row of its own: delete it where that
 * matters.
 */
export async function insertAlertMessage(
  db: Database,
  {
    playerId,
    gameId,
    isLate = false,
    startsAt,
    isProfilePending = false,
    overrides = {},
  }: AlertMessageOptions,
): Promise<MessageWorld & Readonly<{ sheet: Awaited<ReturnType<typeof insertAlertSheet>> }>> {
  const event = await insertReferencedEvent(db, playerId);
  const sheet = await insertAlertSheet(db, { playerId, overrides: { isLate } });
  await insertAlertSection(db, {
    alertSheetId: sheet.id,
    playerEventId: event.id,
    isProfilePending,
  });
  await insertExpectedGame(db, {
    alertSheetId: sheet.id,
    gameId,
    overrides: startsAt === undefined ? {} : { scheduledStartAt: new Date(startsAt) },
  });
  const message = await insertNotificationMessage(db, {
    overrides: { kind: 'alert', playerId, gameId, ...overrides },
  });
  await insertMessageFact(db, { message, overrides: { alertSheetId: sheet.id } });
  await insertMessageEvent(db, { messageId: message.id, playerEventId: event.id });
  return { message, sheet, event };
}
