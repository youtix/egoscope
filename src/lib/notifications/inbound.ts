// The updates that the bot receives (TEL-01, TEL-03, TEL-31, TEL-37): each handled once, by
// webhook or by polling; the linking `/start` from a private chat, the linked chat's own updates
// and its block of the bot read; everything else ignored, without a reply. The webhook tells the
// updates that need the database from the others by the inbound filter alone (module map §1.9),
// and counts the others without it.

import { createHmac } from 'node:crypto';

import { isNull, lt, lte, sql } from 'drizzle-orm';

import { getDb, telegramLinks } from '@/lib/db';
import { readServerEnv } from '@/lib/env';
import { record } from '@/lib/journal';
import { logger } from '@/lib/log';
import { now, toEpochMs } from '@/lib/time';
import { bumpCounter, readInboundFilter } from '@/lib/wake-plan';

import { breakLink } from './link-break';
import { confirmChatLink, lockLink } from './linking';

import type { UpdateClaim } from './linking';
import type { BotCall } from './queries';
import type { Database, Transaction } from '@/lib/db';
import type { Chat, ChatType, InboundUpdate, Telegram } from '@/lib/telegram';
import type { EpochMs } from '@/lib/time';

/**
 * What the handling of an update did (TEL-31): nothing, for an update already handled; the chat
 * linked, or its code refused; the link broken by the linked chat's block of the bot; the linked
 * chat's update, or a stranger's, read; or the update claimed alone, which names no chat.
 */
export type InboundOutcome =
  'already_handled' | 'linked' | 'refused' | 'link_broken' | 'linked_chat' | 'stranger' | 'no_chat';

type ChatUpdate = Exclude<InboundUpdate, Readonly<{ kind: 'start' }>>;

// The only row of telegram_links (TEL-01).
const LINK_ID = 1;
// How long Telegram keeps an update, and so redelivers it: 24 hours (Bot API, `getUpdates`).
const REDELIVERY_WINDOW_MS = 86_400_000;
// The time left to the bot's calls of a webhook delivery, after its answer: four of the
// five minutes that the function runs at most.
const WEBHOOK_CALL_BUDGET_MS = 240_000;

/** The conversation of a chat as the journal and the counters name it: a supergroup is a group. */
const conversationOf = (type: ChatType) => (type === 'supergroup' ? 'group' : type);

/**
 * The claim of the update `updateId` at `at` (TEL-31; notifications domain model §1.1): one
 * conditional write of `last_update_id` and `last_update_at`, the link row created if missing,
 * which succeeds unless the update is at or below the last one handled while that one is less
 * than 24 hours old, a redelivery.
 */
function claimOf(updateId: number): UpdateClaim {
  return async (tx, at) => {
    const handled = { lastUpdateId: updateId, lastUpdateAt: new Date(at) };
    const first = isNull(telegramLinks.lastUpdateId);
    const later = lt(telegramLinks.lastUpdateId, updateId);
    const newSequence = lte(telegramLinks.lastUpdateAt, new Date(at - REDELIVERY_WINDOW_MS));
    const fresh = sql`(${first} or ${later} or ${newSequence})`;
    const claimed = await tx
      .insert(telegramLinks)
      .values({ id: LINK_ID, statusChangedAt: new Date(at), ...handled })
      .onConflictDoUpdate({ target: telegramLinks.id, set: handled, setWhere: fresh })
      .returning({ id: telegramLinks.id });
    return claimed.length > 0 ? 'claimed' : 'already_handled';
  };
}

/**
 * Reads a claimed update that carries no code: nothing more without a chat; the linked chat's
 * block of the bot breaks the link, and its other updates change nothing more; a stranger's is
 * journaled with its instant and its kind of chat, never its content (TEL-03, CL-TEL-06).
 */
async function readClaimed(tx: Transaction, { kind, chat }: ChatUpdate, at: EpochMs) {
  if (chat === null) {
    return 'no_chat';
  }
  const link = await lockLink(tx);
  if (link?.chatId === chat.id) {
    const isBroken = kind === 'blocked' && (await breakLink(tx, at)) === 'broken';
    return isBroken ? 'link_broken' : 'linked_chat';
  }
  const conversation = conversationOf(chat.type);
  await record(tx, {
    messageKey: 'telegram_update_ignored',
    occurredAt: at,
    params: { conversation },
  });
  return 'stranger';
}

/**
 * Handles an update on the database (TEL-01, TEL-03, TEL-31, TEL-37), as polling does with its
 * own database and the webhook for the updates that its filter lets through: claims the update
 * first, in the transaction that handles it, so that a redelivery changes nothing; a `/start
 * <code>` goes to `confirmChatLink`, which links a private chat only; the linked chat's block
 * of the bot breaks the link; a stranger's update is journaled. No chat gets a reply, and only
 * a chat that a code links receives its confirmation.
 */
export async function processUpdate(
  db: Database,
  bot: BotCall,
  update: InboundUpdate,
): Promise<InboundOutcome> {
  const claim = claimOf(update.updateId);
  if (update.kind === 'start') {
    const request = { chat: update.chat, code: update.linkCode, claim };
    const confirmed = await confirmChatLink(db, bot, request);
    if (confirmed.ok) {
      return 'linked';
    }
    return confirmed.error.kind === 'already_handled' ? 'already_handled' : 'refused';
  }
  return db.transaction(async (tx) => {
    const at = now();
    const claimed = await claim(tx, at);
    return claimed === 'claimed' ? readClaimed(tx, update, at) : claimed;
  });
}

/** The key of the inbound filter: the base64url-decoded TELEGRAM_WEBHOOK_SECRET, if set (C-12). */
function filterKey(): Buffer | null {
  const env = readServerEnv();
  const secret = env.ok ? env.env.TELEGRAM_WEBHOOK_SECRET : undefined;
  return secret === undefined ? null : Buffer.from(secret.reveal(), 'base64url');
}

/**
 * Says, from the inbound filter alone, whether an update of `chat` needs the database (module
 * map §1.9, TEL-31): one from the linked chat, or a `/start` from a private chat with the
 * pending code. While the filter or its key is missing or unreadable, none does.
 */
async function requiresDatabase(update: InboundUpdate, chat: Chat): Promise<boolean> {
  const reading = await readInboundFilter();
  const filter = reading.ok ? reading.filter : null;
  const key = filterKey();
  if (filter === null || key === null) {
    return false;
  }
  const digest = (value: string) => createHmac('sha256', key).update(value).digest('hex');
  const isLinkedChat = filter.linkedChat === digest(String(chat.id));
  return (
    isLinkedChat ||
    (update.kind === 'start' &&
      chat.type === 'private' &&
      filter.pendingCode === digest(update.linkCode))
  );
}

/**
 * Handles an update that the webhook received at `at`, after its answer (TEL-01, TEL-03,
 * TEL-31; module map §1.9): an update of the linked chat, or a `/start` from a private chat
 * with the pending code, as the inbound filter tells, opens the database through `getDb` and
 * goes to `processUpdate`, its bot calls bounded by four minutes; any other update opens
 * nothing, and is counted with `at` and its kind of chat, for the next pass to journal
 * (CL-TRV-21); one without a readable chat is neither. Nobody gets a reply.
 */
export async function handleInbound(
  bot: Telegram,
  update: InboundUpdate,
  at: EpochMs,
): Promise<void> {
  const { chat } = update;
  if (chat === null) {
    return;
  }
  if (!(await requiresDatabase(update, chat))) {
    await bumpCounter({ attempt: conversationOf(chat.type) }, at)();
    return;
  }
  const opened = await getDb();
  if (!opened.ok) {
    logger.error('A Telegram update needs the database, which could not be opened.', {
      error: opened.error,
    });
    return;
  }
  const deadline = toEpochMs(at + WEBHOOK_CALL_BUDGET_MS);
  const ctx = { deadline, signal: AbortSignal.timeout(Math.max(0, deadline - now())) };
  await processUpdate(opened.db, { bot, ctx }, update);
}
