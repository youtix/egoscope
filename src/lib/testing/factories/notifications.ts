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

import type { Database } from '@/lib/db';
import type { IsoDate } from '@/lib/time';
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
