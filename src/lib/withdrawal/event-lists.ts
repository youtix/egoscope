// The two reaction lists of the withdrawal of an event (module map section 1.10): the event
// erasers and the Telegram deletions, their types and the function that gives the lists in
// force. `withdraw.ts` runs them. The wiring test of an entry is a `describe` block of
// `event-lists.test.ts` that drives the public operations of `./withdraw` with the lot at 2,
// then at 1.
import 'server-only';

import { eraseEventData as eraseDetectionData } from '@/lib/detection';
import { isLotActive } from '@/lib/navigation';

import type { EventEraser } from './erase-scope';
import type { Database, Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

/**
 * A sent Telegram message about the event, single message, digest or catch-up, as the
 * committed step reads it (notifications.md section 1.8, CL-TEL-09): its
 * `notification_messages` row, which the notifications eraser compares, the chat and
 * Telegram identifiers that its deletion needs, and what the result screen lists.
 */
export type SentMessage = Readonly<{
  messageId: number;
  chatId: number;
  telegramMessageId: number;
  sentAt: EpochMs;
  isDigest: boolean;
}>;

/** A message that Telegram refused to delete or could not be reached for (CL-DSN-13, CL-TEL-09). */
export type MessageLeft = Readonly<{ sentAt: EpochMs; isDigest: boolean }>;

/**
 * What the deletion requests gave, which the result screen shows from memory and nothing
 * stores: how many messages went, and those that stay in the chat (CL-DSN-13, CL-TEL-09).
 */
export type DeletionOutcome = Readonly<{
  deletedCount: number;
  refused: readonly MessageLeft[];
  unreachable: readonly MessageLeft[];
}>;

/**
 * The first step of an entry of the Telegram deletions list, which the withdrawal commits
 * in a transaction `tx` of its own: abandons the unsent messages about event `eventId` and
 * reads the sent ones (sensitive-data.md section 2.1, step 2; CL-TEL-09).
 */
export type CommittedTelegramStep = (
  tx: Transaction,
  eventId: number,
) => Promise<readonly SentMessage[]>;

/**
 * The second step of an entry of the Telegram deletions list, outside any transaction:
 * asks Telegram once to delete each of the `sent` messages, whatever its age, and gives
 * the answers (sensitive-data.md section 2.1, step 3; CL-TEL-09).
 */
export type TelegramDeletionStep = (
  db: Database,
  sent: readonly SentMessage[],
) => Promise<DeletionOutcome>;

/** An entry of the Telegram deletions list (module map section 1.10): its two steps. */
export type TelegramDeletion = Readonly<{
  discardPending: CommittedTelegramStep;
  deleteSent: TelegramDeletionStep;
}>;

/** The two reaction lists that a withdrawal runs (module map section 1.10). */
export type WithdrawalLists = Readonly<{
  eventErasers: readonly EventEraser[];
  telegramDeletions: readonly TelegramDeletion[];
}>;

// The event erasers (module map section 1.10), run in the erasure's transaction before the
// Lot 1 erasers, in this order. Each Lot 2 area's eraser task fills its slot with one
// import and one entry, with the test that proves it (CL-DSN-16).
const LOT2_EVENT_ERASERS: readonly EventEraser[] = [
  // notifications
  // alerts
  // tracking
  // detection
  eraseDetectionData,
];

// The Telegram deletions (module map section 1.10), run before the erasure's transaction.
// The notifications task fills its slot with one import and one entry.
const LOT2_TELEGRAM_DELETIONS: readonly TelegramDeletion[] = [
  // notifications
];

/** The lists of this build: empty while Lot 2 is not active (module map section 1.10). */
export function reactionLists(): WithdrawalLists {
  return isLotActive(2)
    ? { eventErasers: LOT2_EVENT_ERASERS, telegramDeletions: LOT2_TELEGRAM_DELETIONS }
    : { eventErasers: [], telegramDeletions: [] };
}
