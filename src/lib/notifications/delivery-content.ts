// delivery-content.ts: what a message says, judged again when its turn comes to leave, just
// before it is sent (TEL-02, TEL-23): whether something it says still holds, and its text
// composed at that instant. Hours can pass since its creation: a game starts, a request is
// canceled. It only reads; the send locks, discards and records.

import { getParam } from '@/lib/params';
import { MESSAGE_MAX_LENGTH } from '@/lib/telegram';
import { toIsoDate, userDay } from '@/lib/time';

import { composeMessage } from './compose';

import type { ComposeRefusal } from './compose-reads';
import type { ServiceMessageData } from './templates/data';
import type { NotificationMessageRow } from './types';
import type { Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

// The kinds that have no fact by nature, never moot for want of one (TEL-16, CL-TEL-02,
// CL-TEL-07, CL-TEL-19).
const SERVICE_KINDS: ReadonlySet<NotificationMessageRow['kind']> = new Set<
  ServiceMessageData['kind']
>(['link_confirmation', 'test_message', 'daily_cap_reached', 'chat_unlinked_notice']);

type Content =
  // there is nothing left to say
  | Readonly<{ kind: 'moot' }>
  | Readonly<{ kind: 'not_composed'; reason: ComposeRefusal }>
  // a text that the table of messages would refuse to record
  | Readonly<{ kind: 'too_long' }>
  | Readonly<{ kind: 'text'; text: string }>;

/**
 * Whether the day of a cap message has ended at `at` in the owner's zone, from which "no
 * more messages today" is false (TEL-22, CL-TEL-07). No other kind has a cap day.
 */
async function isDayOver(tx: Transaction, capDay: string | null, at: EpochMs): Promise<boolean> {
  if (capDay === null) {
    return false;
  }
  const zone = await getParam(tx, 'display.timeZone');
  return userDay(at, zone) > toIsoDate(capDay);
}

/**
 * The content of the message at `at`, the instant of its send, the caller holding its row
 * (TEL-02, TEL-23): moot for a cap message whose day has ended, and for any other than a
 * service message when none of its facts holds, a digest with nothing left included;
 * refused with the composition's reason; too long past `MESSAGE_MAX_LENGTH` as stored,
 * markup included (CL-TEL-14); else its text, composed at `at`. It writes nothing.
 */
export async function contentOf(
  tx: Transaction,
  message: Readonly<Pick<NotificationMessageRow, 'id' | 'kind' | 'capDay'>>,
  at: EpochMs,
): Promise<Content> {
  // before the composition: an ended day is moot even where nothing can be composed
  if (await isDayOver(tx, message.capDay, at)) {
    return { kind: 'moot' };
  }
  const composed = await composeMessage(tx, message.id, at);
  if (!composed.ok) {
    return { kind: 'not_composed', reason: composed.error };
  }
  const { text, facts } = composed.value;
  if (!SERVICE_KINDS.has(message.kind) && facts.every((fact) => !fact.holds)) {
    return { kind: 'moot' };
  }
  return text.length > MESSAGE_MAX_LENGTH ? { kind: 'too_long' } : { kind: 'text', text };
}
