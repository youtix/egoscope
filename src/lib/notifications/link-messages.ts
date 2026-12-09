// The two messages of the Telegram link (TEL-29, TEL-30): the link confirmation sent to the
// chat that just confirmed, and the last notice sent to the chat it replaced. Both are sent at
// once, within the quota of Telegram; only the notice answers to the master switch and the
// daily cap (TEL-16, CL-TEL-07). Internal to the module: the linking calls them.

import { and, eq, sql } from 'drizzle-orm';

import { notificationDailyCounts, notificationMessages, telegramLinks } from '@/lib/db';
import { logger } from '@/lib/log';
import { absoluteUrl, paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { withQuota } from '@/lib/quotas';
import { now, userDay } from '@/lib/time';

import { callBot } from './queries';
import { capDecision } from './restraint';
import { renderMessage } from './templates';

import type { BotCall } from './queries';
import type { Database, Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

/** The notice to the replaced chat: its chat, its text, and the owner's zone of its day. */
type Notice = Readonly<{ chat: number; text: string; zone: string }>;

// The messages one send counts toward the quota of Telegram (TRV-03).
const ONE_MESSAGE = 1;
const NOTICE = 'chat_unlinked_notice';
const DISCARDED = { status: 'discarded', discardReason: 'unlinked' } as const;
const CAPPED = { status: 'discarded', discardReason: 'daily_cap' } as const;
const LEFT_TO_DELIVERY = 'The Telegram link confirmation is left to the delivery.';
// The longest wait for the quota of Telegram before the notice: one window of the limit of
// one message a second that the owner enters (telegram sheet), so that the notice can follow
// the confirmation that took that second (TEL-30).
const NOTICE_WAIT_MAX_MS = 1000;
// A timer can fire a little before its delay: the wait ends this much past the quota's instant.
const TIMER_SLACK_MS = 10;
// What a notice held back by the daily cap cost Telegram: no request, no message.
const NOTHING_SENT = { httpRequests: 0, messages: 0 } as const;
const NOTICE_QUOTA = {
  service: 'telegram',
  estimate: { messages: ONE_MESSAGE },
  priority: false,
} as const;

/**
 * Sends the link confirmation `id` to `chat` at once (TEL-29), always and never counted
 * toward the daily cap (CL-TEL-07); Telegram's confirmation makes it sent and moves the
 * link's last successful send. A send that fails or waits for the quota, or a text that
 * cannot be written without the app's address, leaves it to send, for the delivery (C-13).
 * Only a confirmation still to send becomes sent, and only a chat still linked moves its last
 * successful send: an unlinking during the send has discarded it (CL-TEL-20).
 */
export async function sendConfirmation(
  db: Database,
  { bot, ctx }: BotCall,
  { id, chat }: Record<'id' | 'chat', number>,
): Promise<void> {
  const settingsUrl = absoluteUrl(paths.notifications());
  if (!settingsUrl.ok) {
    logger.warn(LEFT_TO_DELIVERY, { reason: 'no_app_address' });
    return;
  }
  const zone = await getParam(db, 'display.timeZone');
  const text = renderMessage({ kind: 'link_confirmation', settingsUrl: settingsUrl.value }, zone);
  const sent = await callBot(db, ONE_MESSAGE, async () => bot.sendMessage(ctx, { chat, text }));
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
  const toSend = and(eq(notificationMessages.id, id), eq(notificationMessages.status, 'to_send'));
  // The link row first, then the message, the order of every change of the link (`unlink`).
  await db.transaction(async (tx) => {
    await tx
      .update(telegramLinks)
      .set({ lastSuccessfulSendAt: sentAt })
      .where(eq(telegramLinks.chatId, chat));
    await tx.update(notificationMessages).set(delivery).where(toSend);
  });
}

/**
 * Holds the owner's day of `at` in `notification_daily_counts`, its row created when missing,
 * until the transaction ends (notifications domain model §1.6), and says what the daily cap
 * makes of the notice (CL-TEL-07). Whether the day has its cap message changes nothing: the
 * cap message never takes the place of a notice to a chat that is no longer linked, so a
 * notice at the cap is discarded either way.
 */
async function capOfDay(tx: Transaction, at: EpochMs, zone: string) {
  const capDay = userDay(at, zone);
  const [day] = await tx
    .insert(notificationDailyCounts)
    .values({ capDay })
    .onConflictDoUpdate({
      target: notificationDailyCounts.capDay,
      set: { sentCount: sql`${notificationDailyCounts.sentCount}` },
    })
    .returning({ sentCount: notificationDailyCounts.sentCount });
  const dailyCap = await getParam(tx, 'notifications.dailyCap');
  const cap = { sentCount: day?.sentCount ?? 0, capMessageExists: true };
  return { capDay, decision: capDecision(NOTICE, cap, dailyCap) };
}

/**
 * Sends the notice within the daily cap (TEL-22, CL-TEL-07), the day's count held from the
 * check until the send is recorded (notifications domain model §1.6): sent, it counts once;
 * held back by the cap, it is discarded as `daily_cap`, unsent, and the cap message is left
 * to the next message that would leave, which still finds no cap message for the day;
 * refused by Telegram, it is discarded as unlinked.
 */
async function sendCountedNotice(tx: Transaction, { bot, ctx }: BotCall, notice: Notice) {
  const at = now();
  const { capDay, decision } = await capOfDay(tx, at, notice.zone);
  if (decision !== 'send') {
    await tx
      .insert(notificationMessages)
      .values({ kind: NOTICE, createdAt: new Date(at), ...CAPPED });
    return { ok: true, value: undefined, call: NOTHING_SENT } as const;
  }
  const sent = await bot.sendMessage(ctx, { chat: notice.chat, text: notice.text });
  const sentAt = new Date(now());
  if (!sent.ok) {
    await tx.insert(notificationMessages).values({ kind: NOTICE, createdAt: sentAt, ...DISCARDED });
    return sent;
  }
  const delivery = {
    status: 'sent',
    sentAt,
    text: notice.text,
    chatId: notice.chat,
    telegramMessageId: sent.value.messageId,
  } as const;
  await tx.insert(notificationMessages).values({ kind: NOTICE, createdAt: sentAt, ...delivery });
  await tx
    .update(notificationDailyCounts)
    .set({ sentCount: sql`${notificationDailyCounts.sentCount} + 1` })
    .where(eq(notificationDailyCounts.capDay, capDay));
  return sent;
}

/** Resolves once `ms` milliseconds have passed. */
async function pause(ms: number): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Sends the replaced `chat` its last message, "This chat is no longer linked to Egoscope"
 * (TEL-30), once, unless the master switch is off, which cuts it and writes no message
 * (TEL-16, TEL-25). It goes within the daily cap (CL-TEL-07) and the quota of Telegram
 * (TRV-04): held back by the quota for a second at most, as by the second that the
 * confirmation took, it waits and is tried once more; held back longer, or refused by
 * Telegram, it is discarded as unlinked, never left to the delivery, which sends to the
 * linked chat only.
 */
export async function sendUnlinkedNotice(db: Database, bot: BotCall, chat: number): Promise<void> {
  if (!(await getParam(db, 'notifications.enabled'))) {
    return;
  }
  const zone = await getParam(db, 'display.timeZone');
  const notice = { chat, text: renderMessage({ kind: NOTICE }, zone), zone };
  const attempt = async () =>
    withQuota(db, NOTICE_QUOTA, async () =>
      db.transaction(async (tx) => sendCountedNotice(tx, bot, notice)),
    );
  let guarded = await attempt();
  const availableAt = guarded.ok ? null : guarded.error.availableAt;
  if (availableAt !== null && availableAt - now() <= NOTICE_WAIT_MAX_MS) {
    await pause(availableAt - now() + TIMER_SLACK_MS);
    guarded = await attempt();
  }
  if (guarded.ok) {
    return;
  }
  await db
    .insert(notificationMessages)
    .values({ kind: NOTICE, createdAt: new Date(now()), ...DISCARDED });
}
