import { beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase, withdrawalFingerprints } from '@/lib/db';
import { isDeletedPlayer, matchesWithdrawalFingerprint, withdrawnEventCount } from '@/lib/events';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import {
  insertDeletedPlayerEntry,
  insertWithdrawalFingerprint,
  insertWithdrawnEventCount,
  ledgerEntryCounts,
} from './withdrawal-ledger';

import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 2, 12, 9, 30));
// An invented player and event type.
const PLAYER = '3f2a9c4e-8b1d-4c6a-9e7f-0a1b2c3d4e5f';
const SUBJECT = {
  playerId: PLAYER,
  eventTypeId: 'missed-practice',
  reference: toIsoDate('2026-03-01'),
};

describe('the withdrawal-ledger factories', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(AT));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it('counts no entry in an empty ledger', async () => {
    await expect(ledgerEntryCounts(db)).resolves.toStrictEqual({
      fingerprints: 0,
      deletedPlayers: 0,
    });
  });

  it('[CL-DSN-06] records a live fingerprint at the instant of the clock', async () => {
    await insertWithdrawalFingerprint(db, SUBJECT);

    await expect(matchesWithdrawalFingerprint(db, [SUBJECT])).resolves.toStrictEqual(['exact']);
    await expect(
      db.select({ createdAt: withdrawalFingerprints.createdAt }).from(withdrawalFingerprints),
    ).resolves.toStrictEqual([{ createdAt: new Date(AT) }]);
    await expect(ledgerEntryCounts(db)).resolves.toStrictEqual({
      fingerprints: 1,
      deletedPlayers: 0,
    });
  });

  it('[CL-JOU-24] records the deleted-player entry of a player', async () => {
    await insertDeletedPlayerEntry(db, PLAYER);

    await expect(isDeletedPlayer(db, PLAYER)).resolves.toBe(true);
    await expect(ledgerEntryCounts(db)).resolves.toStrictEqual({
      fingerprints: 0,
      deletedPlayers: 1,
    });
  });

  it('[CL-TRV-06] writes the counter at a value, and keeps a higher one', async () => {
    await insertWithdrawnEventCount(db, 4);
    await insertWithdrawnEventCount(db, 2);

    await expect(withdrawnEventCount(db)).resolves.toBe(4);
  });
});
