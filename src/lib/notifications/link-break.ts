// The break of the link (TEL-37, CL-TEL-20): the linked chat stops receiving, after a permanent
// send failure or once it blocked the bot. The chat is kept, for the owner to see which chat broke
// and to link one again.

import { and, inArray, ne } from 'drizzle-orm';

import { notificationMessages } from '@/lib/db';
import { open } from '@/lib/incidents';

import { BROKEN_LINK, lockLink, saveLink } from './linking';

import type { Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

// The messages that a broken link leaves unsent: those to send and those deferred.
const UNSENT = ['to_send', 'deferred'] as const;

/**
 * Breaks the linked chat's link at `at` (TEL-37, CL-TEL-20; notifications domain model §2.1,
 * `linked` to `broken`): the link broken since `at`, its chat kept; every message to send or
 * deferred failed, retries stopping, but the catch-up, which stays pending; the incident
 * "Telegram link broken" opened. Does nothing when no chat is linked, a broken link included,
 * and says so. The caller writes the failing message's own failure columns.
 */
export async function breakLink(tx: Transaction, at: EpochMs): Promise<'broken' | 'unchanged'> {
  const current = await lockLink(tx);
  if (current?.status !== 'linked') {
    return 'unchanged';
  }
  const { chatId, linkedAt } = current;
  await saveLink(tx, { status: 'broken', chatId, linkedAt }, at);
  await tx
    .update(notificationMessages)
    .set({ status: 'failed' })
    .where(
      and(inArray(notificationMessages.status, UNSENT), ne(notificationMessages.kind, 'catch_up')),
    );
  await open(tx, { ...BROKEN_LINK, since: at });
  return 'broken';
}
