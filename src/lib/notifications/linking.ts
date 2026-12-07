// The link of the owner's private Telegram chat (TEL-29, TEL-30, TEL-31): the one-time code
// and its deep link, the confirmation of a chat, its replacement and the unlinking. Every
// change of the link or of the pending code rewrites the inbound filter that the webhook
// reads (module map §1.9). Only the code's SHA-256 is kept, never the code (CL-TEL-23).

import { createHash, createHmac, randomBytes } from 'node:crypto';

import { and, eq, gt, inArray, isNull, sql } from 'drizzle-orm';

import { notificationMessages, telegramLinkCodes, telegramLinks } from '@/lib/db';
import { readServerEnv } from '@/lib/env';
import { close } from '@/lib/incidents';
import { record } from '@/lib/journal';
import { logger } from '@/lib/log';
import { absoluteUrl, paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { err, ok } from '@/lib/result';
import { deepLink } from '@/lib/telegram';
import { now, toEpochMs } from '@/lib/time';
import { invalidate, writeInboundFilter } from '@/lib/wake-plan';

import { botUsername, callBot } from './queries';
import { renderMessage } from './templates';

import type { BotCall, BotUnavailable } from './queries';
import type { NotificationMessageRow, TelegramLinkRow } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { Chat, ChatType } from '@/lib/telegram';
import type { EpochMs } from '@/lib/time';

/** What the owner needs to link a chat (TEL-29): the deep link, and its fallback. */
export type LinkingStart = Readonly<{
  /** The one-time code, returned this once and never stored (CL-TEL-23). */
  code: string;
  /** The `https://t.me/<bot>?start=<code>` link of "Open Telegram". */
  deepLink: string;
  /** The bot's username, which the fallback shows with the code to send it. */
  botUsername: string;
  expiresAt: EpochMs;
}>;

/** A `/start <code>` that a chat sent the bot (TEL-29). */
export type LinkRequest = Readonly<{ chat: Chat; code: string }>;

/** Why a chat was not linked (TEL-29, TEL-31). */
export type LinkRefusal = Readonly<{
  kind: 'not_private_chat' | 'unknown_code' | 'used_code' | 'expired_code';
}>;

/** A link confirmed: the chat it replaced, which got the last notice, if any (TEL-30). */
export type LinkConfirmed = Readonly<{ replacedChat: number | null }>;

/** Why nothing was unlinked: no chat is linked or awaited. */
export type UnlinkRefusal = Readonly<{ kind: 'not_linked' }>;

type MessageKind = NotificationMessageRow['kind'];
type LinkState = Pick<TelegramLinkRow, 'status' | 'chatId' | 'linkedAt'> &
  Partial<Pick<TelegramLinkRow, 'lastSuccessfulSendAt'>>;

// The only row of telegram_links (TEL-01).
const LINK_ID = 1;
// A code of 32 random bytes, written as 43 base64url characters (TEL-29).
const CODE_BYTES = 32;
const BASE64URL = 'base64url';
const MS_PER_MINUTE = 60_000;
// The messages one send counts toward the quota of Telegram (TRV-03).
const ONE_MESSAGE = 1;
const NOT_LINKED: UnlinkRefusal = { kind: 'not_linked' };
const BROKEN_LINK = { kind: 'telegram_link_broken' } as const;
const DISCARDED = { status: 'discarded', discardReason: 'unlinked' } as const;
const LEFT_TO_DELIVERY = 'The Telegram link confirmation is left to the delivery.';

// The category of the message kinds that have one (notifications domain model §4).
const CATEGORIES = [
  ['backtest_requests', ['backtest_request_to_do', 'deadline_changed', 'deadline_reminder']],
  ['alerts', ['alert', 'alert_update']],
  ['tracked_results', ['tracked_game_result']],
  ['type_proposals', ['new_type_proposal']],
  ['incidents', ['incident_start', 'incident_reminder', 'incident_end', 'export_reminder']],
] as const satisfies readonly (readonly [string, readonly MessageKind[]])[];

const categoryOf = (kind: MessageKind) =>
  CATEGORIES.find(([, kinds]) => kinds.some((each) => each === kind))?.[0];

/** The stored form of a code: its SHA-256, never the code itself (CL-TEL-23). */
const digestOf = (code: string): Uint8Array => createHash('sha256').update(code).digest();

/** The link row, held for the change that follows; none before the first link. */
async function lockLink(tx: Transaction): Promise<TelegramLinkRow | undefined> {
  const [current] = await tx.select().from(telegramLinks).for('update');
  return current;
}

/** Writes the link's new state at `at`, its row created if missing, its version moved (CL-IHM-18). */
async function saveLink(tx: Transaction, state: LinkState, at: EpochMs): Promise<void> {
  const values = { ...state, statusChangedAt: new Date(at) };
  const rowVersion = sql`${telegramLinks.rowVersion} + 1`;
  await tx
    .insert(telegramLinks)
    .values({ id: LINK_ID, ...values })
    .onConflictDoUpdate({ target: telegramLinks.id, set: { ...values, rowVersion } });
}

/** Expires at `at` every code still unused and unexpired (TEL-29, TEL-30). */
async function expireCodes(tx: Transaction, at: EpochMs): Promise<void> {
  const instant = new Date(at);
  const live = and(isNull(telegramLinkCodes.usedAt), gt(telegramLinkCodes.expiresAt, instant));
  await tx.update(telegramLinkCodes).set({ expiresAt: instant }).where(live);
}

/**
 * Writes the Telegram inbound filter (module map §1.9, TEL-31): the HMAC-SHA-256, under the
 * base64url-decoded TELEGRAM_WEBHOOK_SECRET, of the linked chat's identifier and of the
 * pending code, in lowercase hexadecimal. Without the secret nothing is written: the
 * webhook then refuses every request and polling reads the database (C-12). A failed write
 * is logged; the next pass that finds the filter missing writes it.
 */
async function writeFilter(linkedChat: number | null, pendingCode: string | null): Promise<void> {
  const env = readServerEnv();
  const secret = env.ok ? env.env.TELEGRAM_WEBHOOK_SECRET : undefined;
  if (secret === undefined) {
    return;
  }
  const key = Buffer.from(secret.reveal(), BASE64URL);
  const hmac = (value: string | null) =>
    value === null ? null : createHmac('sha256', key).update(value).digest('hex');
  const chat = linkedChat === null ? null : String(linkedChat);
  const written = await writeInboundFilter({
    linkedChat: hmac(chat),
    pendingCode: hmac(pendingCode),
  });
  if (!written.ok) {
    logger.warn('The Telegram inbound filter could not be written.', { error: written.error });
  }
}

/**
 * Stores the SHA-256 of a new code valid `notifications.linkCodeValidityMinutes` from `at`,
 * expires the earlier unused ones, and awaits a chat unless one is linked, which stays
 * linked until another confirms (TEL-29, TEL-30).
 */
async function issueCode(tx: Transaction, code: string, at: EpochMs) {
  const minutes = await getParam(tx, 'notifications.linkCodeValidityMinutes');
  const expiresAt = toEpochMs(at + minutes * MS_PER_MINUTE);
  await expireCodes(tx, at);
  await tx.insert(telegramLinkCodes).values({
    codeSha256: digestOf(code),
    createdAt: new Date(at),
    expiresAt: new Date(expiresAt),
  });
  const current = await lockLink(tx);
  const inboundMode = current?.inboundMode ?? 'webhook';
  if (current?.status === 'linked') {
    return { expiresAt, inboundMode, linkedChat: current.chatId };
  }
  await saveLink(tx, { status: 'awaiting_confirmation', chatId: null, linkedAt: null }, at);
  return { expiresAt, inboundMode, linkedChat: null };
}

/**
 * Starts linking a chat (TEL-29): reads the bot's username with `getMe` within the quota
 * of Telegram, draws a one-time code of 32 random bytes, 43 base64url characters, stores
 * only its SHA-256, valid `notifications.linkCodeValidityMinutes`, and expires the earlier
 * unused codes. Returns the code this once with the deep link and the fallback, or why the
 * bot gave no username, changing nothing then. A linked chat stays linked until another
 * confirms (TEL-30). In polling mode, drops the wake plan so that the next pass polls for
 * the code (module map §1.9).
 */
export async function startLinking(
  db: Database,
  bot: BotCall,
): Promise<Result<LinkingStart, BotUnavailable>> {
  const username = await botUsername(db, bot);
  if (!username.ok) {
    return username;
  }
  const code = randomBytes(CODE_BYTES).toString(BASE64URL);
  const issued = await db.transaction(async (tx) => issueCode(tx, code, now()));
  await writeFilter(issued.linkedChat, code);
  const dropped = issued.inboundMode === 'polling' ? await invalidate() : { ok: true };
  if (!dropped.ok) {
    logger.warn('The wake plan could not be dropped for Telegram polling.');
  }
  const { value: botName } = username;
  return ok({
    code,
    deepLink: deepLink(botName, code),
    botUsername: botName,
    expiresAt: issued.expiresAt,
  });
}

/**
 * Links `chatId` with the valid code `codeId` at `at` (TEL-29, TEL-30): the code used, the
 * chat linked since `at`, the link confirmation to send, the broken-link incident closed.
 * Returns the confirmation's id and the linked chat it replaced; the pending messages go
 * to the new chat (CL-TEL-20).
 */
async function linkChat(
  tx: Transaction,
  { chatId, codeId }: Record<'chatId' | 'codeId', number>,
  at: EpochMs,
) {
  await tx
    .update(telegramLinkCodes)
    .set({ usedAt: new Date(at) })
    .where(eq(telegramLinkCodes.id, codeId));
  const previous = await lockLink(tx);
  const replacedChat =
    previous?.status === 'linked' && previous.chatId !== chatId ? previous.chatId : null;
  await saveLink(tx, { status: 'linked', chatId, linkedAt: new Date(at) }, at);
  const [confirmation] = await tx
    .insert(notificationMessages)
    .values({ kind: 'link_confirmation', createdAt: new Date(at) })
    .returning({ id: notificationMessages.id });
  if (confirmation === undefined) {
    throw new Error('The link confirmation was not written.');
  }
  await close(tx, BROKEN_LINK);
  await record(tx, { messageKey: 'telegram_linked' });
  return { confirmationId: confirmation.id, replacedChat };
}

/** Journals the refusal of a code sent from a chat of `chatType`, without the code (TEL-31, CL-TEL-23). */
async function refuse(tx: Transaction, chatType: ChatType, refusal: LinkRefusal) {
  // The conversation that the entry names: a supergroup is a group (TEL-31).
  const conversation = chatType === 'supergroup' ? 'group' : chatType;
  await record(tx, { messageKey: 'telegram_link_code_refused', params: { conversation } });
  return err(refusal);
}

/**
 * Checks the code of `request` at `at` and links its chat (TEL-29): a group or a channel is
 * refused whatever its code, then an unknown, a used and an expired code (TEL-31).
 */
async function checkAndLink(tx: Transaction, { chat, code }: LinkRequest, at: EpochMs) {
  if (chat.type !== 'private') {
    return refuse(tx, chat.type, { kind: 'not_private_chat' });
  }
  const sameCode = eq(telegramLinkCodes.codeSha256, digestOf(code));
  const [row] = await tx.select().from(telegramLinkCodes).where(sameCode).for('update');
  if (row === undefined) {
    return refuse(tx, chat.type, { kind: 'unknown_code' });
  }
  if (row.usedAt !== null) {
    return refuse(tx, chat.type, { kind: 'used_code' });
  }
  if (row.expiresAt.getTime() <= at) {
    return refuse(tx, chat.type, { kind: 'expired_code' });
  }
  return ok(await linkChat(tx, { chatId: chat.id, codeId: row.id }, at));
}

/** Sends `text` to `chat` within the quota of Telegram (TRV-03). */
async function sendTo(
  db: Database,
  { bot, ctx }: BotCall,
  { chat, text }: Readonly<{ chat: number; text: string }>,
) {
  return callBot(db, ONE_MESSAGE, async () => bot.sendMessage(ctx, { chat, text }));
}

/**
 * Sends the link confirmation `id` to `chat` at once (TEL-29), always and never counted
 * toward the daily cap (CL-TEL-07); Telegram's confirmation makes it sent and moves the
 * link's last successful send. A send that fails or waits for the quota, or a text that
 * cannot be written without the app's address, leaves it to send, for the delivery (C-13).
 */
async function sendConfirmation(
  db: Database,
  bot: BotCall,
  { id, chat }: Record<'id' | 'chat', number>,
) {
  const settingsUrl = absoluteUrl(paths.notifications());
  if (!settingsUrl.ok) {
    logger.warn(LEFT_TO_DELIVERY, { reason: 'no_app_address' });
    return;
  }
  const zone = await getParam(db, 'display.timeZone');
  const text = renderMessage({ kind: 'link_confirmation', settingsUrl: settingsUrl.value }, zone);
  const sent = await sendTo(db, bot, { chat, text });
  if (!sent.ok) {
    logger.warn(LEFT_TO_DELIVERY, { reason: sent.error.kind });
    return;
  }
  const sentAt = new Date(now());
  const delivery = {
    status: 'sent',
    sentAt,
    text,
    chatId: chat,
    telegramMessageId: sent.value.messageId,
  } as const;
  await db.transaction(async (tx) => {
    await tx.update(notificationMessages).set(delivery).where(eq(notificationMessages.id, id));
    await tx
      .update(telegramLinks)
      .set({ lastSuccessfulSendAt: sentAt })
      .where(eq(telegramLinks.id, LINK_ID));
  });
}

/**
 * Sends the replaced `chat` its last message, "This chat is no longer linked to Egoscope"
 * (TEL-30), once: the message is written after the attempt, sent, or discarded as unlinked
 * when Telegram or the quota refused it, never left to the delivery, which sends to the
 * linked chat only.
 */
async function sendUnlinkedNotice(db: Database, bot: BotCall, chat: number): Promise<void> {
  const zone = await getParam(db, 'display.timeZone');
  const text = renderMessage({ kind: 'chat_unlinked_notice' }, zone);
  const sent = await sendTo(db, bot, { chat, text });
  const createdAt = new Date(now());
  const delivery = sent.ok
    ? {
        status: 'sent' as const,
        sentAt: createdAt,
        text,
        chatId: chat,
        telegramMessageId: sent.value.messageId,
      }
    : DISCARDED;
  await db
    .insert(notificationMessages)
    .values({ kind: 'chat_unlinked_notice', createdAt, ...delivery });
}

/**
 * Links the private chat that sent the one-time code (TEL-29, TEL-30): only on a code that
 * exists, unexpired and unused; the chat linked since now, the code used, the 'Telegram
 * link broken' incident closed, the link confirmation sent at once. A linked chat stays
 * linked until another confirms, then gets "This chat is no longer linked to Egoscope",
 * while the pending messages go to the new one (CL-TEL-20). A group or a channel, or an
 * unknown, used or expired code, is refused with its reason and journaled without the
 * code, and nobody gets a reply (TEL-31, CL-TEL-06, CL-TEL-23).
 */
export async function confirmChatLink(
  db: Database,
  bot: BotCall,
  request: LinkRequest,
): Promise<Result<LinkConfirmed, LinkRefusal>> {
  const checked = await db.transaction(async (tx) => checkAndLink(tx, request, now()));
  if (!checked.ok) {
    return checked;
  }
  const { confirmationId, replacedChat } = checked.value;
  await writeFilter(request.chat.id, null);
  await sendConfirmation(db, bot, { id: confirmationId, chat: request.chat.id });
  if (replacedChat !== null) {
    await sendUnlinkedNotice(db, bot, replacedChat);
  }
  return ok({ replacedChat });
}

/**
 * Discards every message not yet sent as 'unlinked' (CL-TEL-20), journaling each one to
 * send or deferred that has a category (notifications domain model §2.2).
 */
async function discardUnsent(tx: Transaction): Promise<void> {
  await tx
    .update(notificationMessages)
    .set(DISCARDED)
    .where(eq(notificationMessages.status, 'failed'));
  const pending = await tx
    .update(notificationMessages)
    .set(DISCARDED)
    .where(inArray(notificationMessages.status, ['to_send', 'deferred']))
    .returning({ id: notificationMessages.id, kind: notificationMessages.kind });
  for (const { id, kind } of pending) {
    const category = categoryOf(kind);
    if (category === undefined) {
      continue;
    }
    const entry = { notificationMessageId: id, params: { category } };
    await record(tx, { messageKey: 'telegram_message_discarded', ...entry });
  }
}

/**
 * Unlinks the chat (TEL-30, CL-TEL-20): stops all sending, discards every message not yet
 * sent as 'unlinked' and expires the pending codes, sending nothing; the link is emptied
 * but for the updates it follows. Refused while nothing is linked or awaited.
 */
export async function unlink(db: Database): Promise<Result<undefined, UnlinkRefusal>> {
  const at = now();
  const wasLinked = await db.transaction(async (tx) => {
    const current = await lockLink(tx);
    if (current === undefined || current.status === 'not_linked') {
      return false;
    }
    const emptied = {
      status: 'not_linked',
      chatId: null,
      linkedAt: null,
      lastSuccessfulSendAt: null,
    } as const;
    await saveLink(tx, emptied, at);
    await expireCodes(tx, at);
    await discardUnsent(tx);
    await record(tx, { messageKey: 'telegram_unlinked' });
    return true;
  });
  if (!wasLinked) {
    return err(NOT_LINKED);
  }
  await writeFilter(null, null);
  return ok(undefined);
}
