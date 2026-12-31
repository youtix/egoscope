// The break of the link (TEL-37, CL-TEL-20): the linked chat stops receiving, after a permanent
// send failure or once it blocked the bot. The chat is kept, for the owner to see which chat broke
// and to link one again.

import { and, asc, inArray, ne } from 'drizzle-orm';

import { notificationMessages } from '@/lib/db';
import { open } from '@/lib/incidents';
import { record } from '@/lib/journal';

import { SERVICE_MESSAGE_KINDS } from './delivery-cap';
import { BROKEN_LINK, categoryOf, lockLink, saveLink } from './linking';

import type { NotificationMessageRow } from './types';
import type { Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

// The messages that a broken link leaves unsent: those to send and those deferred.
const UNSENT = ['to_send', 'deferred'] as const;

/** Journals the message `id` of `kind` as failed, by its category or else by its kind (TEL-34). */
async function journalFailed(
  tx: Transaction,
  { id, kind }: Readonly<Pick<NotificationMessageRow, 'id' | 'kind'>>,
): Promise<void> {
  const category = categoryOf(kind);
  if (category !== undefined) {
    const entry = { notificationMessageId: id, params: { category } };
    await record(tx, { messageKey: 'telegram_message_failed', ...entry });
    return;
  }
  // Every kind without a category is in the list, which gives the type that the entry takes.
  const named = SERVICE_MESSAGE_KINDS.filter((each) => each === kind);
  for (const message of named) {
    const entry = { notificationMessageId: id, params: { message } };
    await record(tx, { messageKey: 'telegram_service_message_failed', ...entry });
  }
}

/**
 * Fails every message to send or deferred but the catch-up: locks them FOR UPDATE in ascending
 * id, changes them, then journals each one in that order (TEL-34).
 */
async function failUnsent(tx: Transaction): Promise<void> {
  const { id, kind, status } = notificationMessages;
  const held = await tx
    .select({ id, kind })
    .from(notificationMessages)
    .where(and(inArray(status, UNSENT), ne(kind, 'catch_up')))
    .orderBy(asc(id))
    .for('update');
  if (held.length === 0) {
    return;
  }
  const ids = held.map((message) => message.id);
  await tx.update(notificationMessages).set({ status: 'failed' }).where(inArray(id, ids));
  for (const message of held) {
    await journalFailed(tx, message);
  }
}

/**
 * Breaks the linked chat's link at `at` (TEL-37, CL-TEL-20; notifications domain model §2.1,
 * `linked` to `broken`): the link broken since `at`, its chat kept; every message to send or
 * deferred failed, retries stopping, but the catch-up, which stays pending, each one journaled
 * by its category or its kind (TEL-34); then the incident "Telegram link broken" opened. Does
 * nothing when no chat is linked, a broken link included, and says so. The caller writes the
 * failing message's own failure columns.
 */
export async function breakLink(tx: Transaction, at: EpochMs): Promise<'broken' | 'unchanged'> {
  const current = await lockLink(tx);
  if (current?.status !== 'linked') {
    return 'unchanged';
  }
  const { chatId, linkedAt } = current;
  await saveLink(tx, { status: 'broken', chatId, linkedAt }, at);
  await failUnsent(tx);
  await open(tx, { ...BROKEN_LINK, since: at });
  return 'broken';
}
