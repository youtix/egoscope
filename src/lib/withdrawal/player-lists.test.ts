import { describe, expect, it, vi } from 'vitest';

import { ok } from '@/lib/result';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';

import type { PlayerEraser } from './erase-player';
import type { PlayerTelegramDeletion } from './player-lists';

/** `value`, given after a turn of the event loop, as an asynchronous step gives it. */
async function later<T>(value: T): Promise<T> {
  await Promise.resolve();
  return value;
}

/** An eraser with nothing to erase. */
const accepting: PlayerEraser = async () => later(ok(undefined));

/** A Telegram deletion that reads no message and deletes none. */
const silent: PlayerTelegramDeletion = {
  discardPending: async () => later([]),
  deleteSent: async () => later({ deletedCount: 0, refused: [], unreachable: [] }),
};

describe('the lists of a player’s deletion', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it.each([
    { lot: '1', given: 0 },
    { lot: '2', given: 1 },
  ])(
    '[CL-TEL-09] gives $given entry of each list while the lot is $lot',
    async ({ lot, given }) => {
      vi.stubEnv('EGOSCOPE_LOT', lot);
      vi.resetModules();
      const { listsInForce } = await import('./player-lists');
      const lists = listsInForce({
        playerErasers: [accepting],
        telegramDeletions: [silent],
      });

      expect([lists.playerErasers.length, lists.telegramDeletions.length]).toStrictEqual([
        given,
        given,
      ]);
    },
  );
});

// Player erasers: notifications.

// Player erasers: alerts.

// Player erasers: tracking.

// Player erasers: detection.

// Telegram deletions: notifications.
