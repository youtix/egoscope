// The link of the owner's private Telegram chat (TEL-29, TEL-30, TEL-31): the one-time code
// and its deep link, the confirmation of a chat, its replacement and the unlinking. Every
// change of the link or of the pending code rewrites the inbound filter that the webhook
// reads (module map §1.9). Only the code's SHA-256 is kept, never the code (CL-TEL-23).

import { createHash, createHmac, randomBytes } from 'node:crypto';

import { and, asc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';

import { notificationMessages, telegramLinkCodes, telegramLinks } from '@/lib/db';
import { readServerEnv } from '@/lib/env';
import { close } from '@/lib/incidents';
import { record } from '@/lib/journal';
import { logger } from '@/lib/log';
import { getParam } from '@/lib/params';
import { err, ok } from '@/lib/result';
import { deepLink } from '@/lib/telegram';
import { now, toEpochMs } from '@/lib/time';
import { invalidate, writeInboundFilter } from '@/lib/wake-plan';

import { sendConfirmation, sendUnlinkedNotice } from './link-messages';
import { botUsername } from './queries';

import type { BotCall, BotUnavailable } from './queries';
import type { NotificationMessageRow, TelegramLinkRow } from './types';
import type { Database, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { Chat, ChatType } from '@/lib/telegram';
import type { EpochMs } from '@/lib/time';
import type { SQL } from 'drizzle-orm';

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

/**
 * The claim of the update that carried a `/start <code>`, which the confirmation's transaction
 * runs first at its instant `at` (TEL-31): `claimed` when the update is handled now, or
 * `already_handled`, a redelivery that changes nothing.
 */
export type UpdateClaim = (tx: Transaction, at: EpochMs) => Promise<'claimed' | 'already_handled'>;

/** A `/start <code>` that a chat sent the bot (TEL-29), with the claim of its update, if any. */
export type LinkRequest = Readonly<{ chat: Chat; code: string; claim?: UpdateClaim }>;

/** Why a chat was not linked (TEL-29, TEL-31). */
export type LinkRefusal = Readonly<{
  kind: 'not_private_chat' | 'unknown_code' | 'used_code' | 'expired_code';
}>;

/** An update already handled, which the confirmation left as it found everything (TEL-31). */
type AlreadyHandled = Readonly<{ kind: 'already_handled' }>;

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
const NOT_LINKED: UnlinkRefusal = { kind: 'not_linked' };
const ALREADY_HANDLED: AlreadyHandled = { kind: 'already_handled' };
/** The incident of a broken link (TEL-37), which a link closes. */
export const BROKEN_LINK = { kind: 'telegram_link_broken' } as const;

// The category of the message kinds that have one (notifications domain model §4).
const CATEGORIES = [
  ['backtest_requests', ['backtest_request_to_do', 'deadline_changed', 'deadline_reminder']],
  ['alerts', ['alert', 'alert_update']],
  ['tracked_results', ['tracked_game_result']],
  ['type_proposals', ['new_type_proposal']],
  ['incidents', ['incident_start', 'incident_reminder', 'incident_end', 'export_reminder']],
] as const satisfies readonly (readonly [string, readonly MessageKind[]])[];
type MessageCategory = (typeof CATEGORIES)[number][0];

/**
 * The category of the message kind `kind`, under which the journal records its discard;
 * none for a kind outside the categories (TEL-24, notifications domain model §4).
 */
export const categoryOf = (kind: MessageKind): MessageCategory | undefined =>
  CATEGORIES.find(([, kinds]) => kinds.some((each) => each === kind))?.[0];

/** The stored form of a code: its SHA-256, never the code itself (CL-TEL-23). */
const digestOf = (code: string): Uint8Array => createHash('sha256').update(code).digest();

/** The link row, held for the change that follows; none before the first link. */
export async function lockLink(tx: Transaction): Promise<TelegramLinkRow | undefined> {
  const [current] = await tx.select().from(telegramLinks).for('update');
  return current;
}

/** Writes the link's new state at `at`, its row created if missing, its version moved (CL-IHM-18). */
export async function saveLink(tx: Transaction, state: LinkState, at: EpochMs): Promise<void> {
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

/** The two digests of the inbound filter, for a chat's identifier and for a code (module map §1.9). */
type FilterDigests = Readonly<{
  chat: (chatId: number) => string;
  code: (code: string) => string;
}>;

/**
 * The digests that the inbound filter holds and that the webhook compares with it (module map
 * §1.9, TEL-31): the HMAC-SHA-256, under the base64url-decoded TELEGRAM_WEBHOOK_SECRET, of a
 * chat's identifier as a decimal string and of a code as received, in lowercase hexadecimal.
 * None without the secret (C-12).
 */
export function filterDigests(): FilterDigests | null {
  const env = readServerEnv();
  const secret = env.ok ? env.env.TELEGRAM_WEBHOOK_SECRET : undefined;
  if (secret === undefined) {
    return null;
  }
  const key = Buffer.from(secret.reveal(), BASE64URL);
  const hmac = (value: string) => createHmac('sha256', key).update(value).digest('hex');
  return { chat: (chatId) => hmac(String(chatId)), code: hmac };
}

/**
 * The conversation of a chat as the journal and the counters name it: a supergroup is a group
 * (TEL-31, CL-TRV-21).
 */
export const conversationOf = (type: ChatType): Exclude<ChatType, 'supergroup'> =>
  type === 'supergroup' ? 'group' : type;

/**
 * Writes the Telegram inbound filter (module map §1.9, TEL-31): the digests of the linked
 * chat's identifier and of the pending code (`filterDigests`). Without the secret nothing is
 * written: the webhook then refuses every request and polling reads the database (C-12). A
 * failed write is logged; the next pass that finds the filter missing writes it. Exported for the
 * module only.
 */
export async function writeFilter(
  linkedChat: number | null,
  pendingCode: string | null,
): Promise<void> {
  const digests = filterDigests();
  if (digests === null) {
    return;
  }
  const written = await writeInboundFilter({
    linkedChat: linkedChat === null ? null : digests.chat(linkedChat),
    pendingCode: pendingCode === null ? null : digests.code(pendingCode),
  });
  if (!written.ok) {
    logger.warn('The Telegram inbound filter could not be written.', { error: written.error });
  }
}

/**
 * Stores the SHA-256 of a new code valid `notifications.linkCodeValidityMinutes` from `at`,
 * expires the earlier unused ones, and awaits a chat unless one is linked, which stays
 * linked until another confirms (TEL-29, TEL-30). The link row is locked first, as every
 * change of the link or of its codes does, so that two of them wait for each other.
 */
async function issueCode(tx: Transaction, code: string, at: EpochMs) {
  const current = await lockLink(tx);
  const minutes = await getParam(tx, 'notifications.linkCodeValidityMinutes');
  const expiresAt = toEpochMs(at + minutes * MS_PER_MINUTE);
  await expireCodes(tx, at);
  await tx.insert(telegramLinkCodes).values({
    codeSha256: digestOf(code),
    createdAt: new Date(at),
    expiresAt: new Date(expiresAt),
  });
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
  {
    chatId,
    codeId,
    previous,
  }: Readonly<{ chatId: number; codeId: number; previous: TelegramLinkRow | undefined }>,
  at: EpochMs,
) {
  await tx
    .update(telegramLinkCodes)
    .set({ usedAt: new Date(at) })
    .where(eq(telegramLinkCodes.id, codeId));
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
  const conversation = conversationOf(chatType);
  await record(tx, { messageKey: 'telegram_link_code_refused', params: { conversation } });
  return err(refusal);
}

/**
 * Checks the code of `request` at `at` and links its chat (TEL-29): a group or a channel is
 * refused whatever its code, then an unknown, a used and an expired code (TEL-31). The link
 * row is locked before the code's, in the order of every change of the link.
 */
async function checkAndLink(tx: Transaction, { chat, code }: LinkRequest, at: EpochMs) {
  if (chat.type !== 'private') {
    return refuse(tx, chat.type, { kind: 'not_private_chat' });
  }
  const previous = await lockLink(tx);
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
  return ok(await linkChat(tx, { chatId: chat.id, codeId: row.id, previous }, at));
}

/**
 * Links the private chat that sent the one-time code (TEL-29, TEL-30): only on a code that
 * exists, unexpired and unused; the chat linked since now, the code used, the 'Telegram
 * link broken' incident closed, the link confirmation sent at once. A linked chat stays
 * linked until another confirms, then gets "This chat is no longer linked to Egoscope"
 * within the master switch, the daily cap and the quota (TEL-16, CL-TEL-07), while the
 * pending messages go to the new one (CL-TEL-20). A group or a channel, or an
 * unknown, used or expired code, is refused with its reason and journaled without the
 * code, and nobody gets a reply (TEL-31, CL-TEL-06, CL-TEL-23). The claim of the update, when
 * the request carries one, runs first in the same transaction: on an update already handled
 * nothing else runs, and the answer says so (TEL-31).
 */
export async function confirmChatLink(
  db: Database,
  bot: BotCall,
  request: LinkRequest,
): Promise<Result<LinkConfirmed, LinkRefusal | AlreadyHandled>> {
  const checked = await db.transaction(async (tx) => {
    const at = now();
    const claim = await request.claim?.(tx, at);
    return claim === 'already_handled' ? err(ALREADY_HANDLED) : checkAndLink(tx, request, at);
  });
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
 * Discards for `reason` every message not yet sent, to send, deferred or failed, that `which`
 * selects, all of them without it (TEL-26, CL-TEL-20): locks them FOR UPDATE in ascending id,
 * changes them, then journals in that order each one that was to send or deferred and has a
 * category (notifications domain model §2.2). Exported for the module only.
 */
export async function discardUnsent(
  tx: Transaction,
  reason: NonNullable<NotificationMessageRow['discardReason']>,
  which?: SQL,
): Promise<void> {
  const { id, kind, status } = notificationMessages;
  const held = await tx
    .select({ id, kind, status })
    .from(notificationMessages)
    .where(and(inArray(status, ['to_send', 'deferred', 'failed']), which))
    .orderBy(asc(id))
    .for('update');
  if (held.length === 0) {
    return;
  }
  const ids = held.map((message) => message.id);
  const discarded = { status: 'discarded', discardReason: reason } as const;
  await tx.update(notificationMessages).set(discarded).where(inArray(id, ids));
  for (const message of held) {
    const category = categoryOf(message.kind);
    if (category === undefined || message.status === 'failed') {
      continue;
    }
    const entry = { notificationMessageId: message.id, params: { category } };
    await record(tx, { messageKey: 'telegram_message_discarded', ...entry });
  }
}

/**
 * Unlinks the chat (TEL-30, CL-TEL-20): stops all sending, discards every message not yet
 * sent as 'unlinked' and expires the pending codes, sending nothing; the link is emptied
 * but for the updates it follows, and a broken link's incident is closed, since no chat is
 * to be linked again (TEL-37). Refused while nothing is linked or awaited.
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
    await discardUnsent(tx, 'unlinked');
    await close(tx, BROKEN_LINK);
    await record(tx, { messageKey: 'telegram_unlinked' });
    return true;
  });
  if (!wasLinked) {
    return err(NOT_LINKED);
  }
  await writeFilter(null, null);
  return ok(undefined);
}
