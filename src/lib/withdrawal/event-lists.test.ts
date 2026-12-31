import { count } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, events, tallyExits, withdrawalFingerprints } from '@/lib/db';
import { withdrawnEventCount } from '@/lib/events';
import { ok } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { DeletionOutcome } from './event-lists';
import type { Database } from '@/lib/db';
import type { EventRow } from '@/lib/testing';

// 1 December 2026 at noon UTC: the clock of every withdrawal.
const T = toEpochMs(Date.UTC(2026, 11, 1, 12));
const NOTHING_DELETED: DeletionOutcome = { deletedCount: 0, refused: [], unreachable: [] };

/** A database of the test's own, on the clock T. */
async function database(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(T)));
  const created = await createTestDatabase();
  onTestFinished(created.close);
  return created.db;
}

/** A historical media storm of the first invented player, which their import added. */
async function historicalEvent(db: Database): Promise<EventRow> {
  await insertEventType(db);
  const player = await insertPlayer(db);
  const request = await insertRequest(db, { playerId: player.id });
  const imported = await insertImport(db, { request });
  return insertHistoricalEvent(db, { playerId: player.id, originImportId: imported.id });
}

describe('the event lists of a withdrawal', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it.each(['1', '2'])(
    '[DSN-26] [CL-DSN-16] [CL-TEL-09] [CL-TAX-09] withdraws and erases by split through the public operations with the lot at %s: only the withdrawal records a fingerprint and grows the counter, only the split leaves a tally exit, and the lists run no Telegram deletion and no Lot 2 eraser',
    async (lot) => {
      vi.stubEnv('EGOSCOPE_LOT', lot);
      vi.resetModules();
      const withdrawal = await import('./withdraw');
      const db = await database();
      const event = await historicalEvent(db);
      const split = await insertHistoricalEvent(db, {
        playerId: event.playerId,
        originImportId: event.originImportId ?? 0,
        overrides: { referenceDateOn: '2024-12-01' },
      });

      const results = {
        deleted: await withdrawal.deleteSentMessagesAbout(db, event.id),
        withdrawn: await withdrawal.withdrawEvent(db, event.id),
        erased: await db.transaction(async (tx) =>
          withdrawal.eraseEventWithScope(tx, split.id, {
            kind: 'split_erasure',
            sentMessageIds: [],
          }),
        ),
        left: await db.select().from(events),
        exits: await db.select({ reason: tallyExits.exitReason }).from(tallyExits),
      };
      const [ledger] = await db.select({ rows: count() }).from(withdrawalFingerprints);
      const fingerprints = ledger?.rows;
      const counter = await withdrawnEventCount(db);

      expect({ ...results, ledger: { fingerprints, counter } }).toStrictEqual({
        deleted: { sentMessageIds: [], outcome: NOTHING_DELETED },
        withdrawn: ok(NOTHING_DELETED),
        erased: ok(undefined),
        left: [],
        exits: [{ reason: 'erased' }],
        ledger: { fingerprints: 1, counter: 1 },
      });
    },
  );
});

// Event erasers: notifications.

// Event erasers: alerts.

// Event erasers: tracking.

// Event erasers: detection.

// Telegram deletions: notifications.
