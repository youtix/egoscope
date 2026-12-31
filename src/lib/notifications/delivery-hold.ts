// What the send of one message holds first (TEL-16, DSN-31): the linked chat, then the message,
// both until the transaction ends, with what the settings in force refuse discarded on the way.
// Internal to the module: the delivery calls it before it judges, composes and sends.

import { eq } from 'drizzle-orm';

import { notificationMessages } from '@/lib/db';

import { discardRefused } from './dispatch-discards';
import { lockLink } from './linking';

import type { NotificationMessageRow } from './types';
import type { Transaction } from '@/lib/db';

/** Says whether a held message is still one to send: nobody deferred, grouped, sent or discarded it. */
const isToSend = ({ status }: NotificationMessageRow): boolean => status === 'to_send';

/**
 * Holds until the transaction ends the link, then the message `messageId`, and gives the chat to
 * send to with the message's row; `null` when nothing must leave. The chat is the one linked now,
 * never one read from a message (DSN-31): a broken link keeps its chat, which gets nothing. What
 * the settings in force refuse is discarded and journaled between the two (TEL-16, CL-TEL-20), and
 * the status is read once the message is held, so that one that another transaction deferred,
 * grouped, sent or discarded meanwhile is left alone.
 */
export async function holdForSend(
  tx: Transaction,
  messageId: number,
): Promise<Readonly<{ chat: number; message: NotificationMessageRow }> | null> {
  const link = await lockLink(tx);
  const chat = link?.status === 'linked' ? link.chatId : null;
  if (chat === null) {
    return null;
  }
  await discardRefused(tx);
  const [message] = await tx
    .select()
    .from(notificationMessages)
    .where(eq(notificationMessages.id, messageId))
    .for('update');
  return message !== undefined && isToSend(message) ? { chat, message } : null;
}
