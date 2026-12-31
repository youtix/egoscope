// The two reaction lists of the deletion of a player's data (module map section 1.10): the
// player erasers and the player's Telegram deletions, their types and the function that
// gives the lists in force. `player-data.ts` runs them. The wiring test of an entry is a
// `describe` block of `player-lists.test.ts` that drives `deletePlayerData` of
// `./player-data` with the lot at 2, then at 1.
import 'server-only';

import { isLotActive } from '@/lib/navigation';

import type { PlayerEraser } from './erase-player';
import type { SentMessage, TelegramDeletionStep } from './event-lists';
import type { Transaction } from '@/lib/db';

/**
 * The first step of an entry of the player's Telegram deletions list, which the deletion
 * commits in a transaction `tx` of its own: abandons the unsent messages about player
 * `playerId` and their events, and reads the sent ones (sensitive-data.md section 2.2;
 * CL-TEL-09).
 */
export type CommittedPlayerTelegramStep = (
  tx: Transaction,
  playerId: string,
) => Promise<readonly SentMessage[]>;

/** An entry of the player's Telegram deletions list (module map section 1.10): its two steps. */
export type PlayerTelegramDeletion = Readonly<{
  discardPending: CommittedPlayerTelegramStep;
  deleteSent: TelegramDeletionStep;
}>;

/** The two reaction lists that the deletion of a player's data runs (module map section 1.10). */
export type PlayerDeletionLists = Readonly<{
  playerErasers: readonly PlayerEraser[];
  telegramDeletions: readonly PlayerTelegramDeletion[];
}>;

// The two lists (module map section 1.10): the player erasers, run in the erasure's
// transaction once the player's events are erased, in this order, and the Telegram
// deletions, run before that transaction. Each Lot 2 area's task fills its slot with one
// import and one entry, with the test that proves it.
export const LOT2_LISTS: PlayerDeletionLists = {
  playerErasers: [
    // notifications
    // alerts
    // tracking
    // detection
  ],
  telegramDeletions: [
    // notifications
  ],
};

/** The entries of `lists` while Lot 2 is active, and none before (module map section 1.10). */
export function listsInForce(lists: PlayerDeletionLists): PlayerDeletionLists {
  return isLotActive(2) ? lists : { playerErasers: [], telegramDeletions: [] };
}
