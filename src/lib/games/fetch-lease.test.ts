import { asc, isNotNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase, fetchQueueItems } from '@/lib/db';
import { FUNCTION_LIMIT_MS } from '@/lib/quotas';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import { deleteUnit, leaseNext } from './fetch-lease';

import type { Database } from '@/lib/db';

const MINUTE = 60_000;
const HOUR = 3_600_000;
// The host's function limit, for which a run holds the unit it reads (TRV-30).
const LEASE_MS = FUNCTION_LIMIT_MS;
const NOW = toEpochMs(Date.UTC(2026, 10, 25, 9));
const CURRENT = '2026-27';
const SOURCE = 'sportsdataverse_espn';

type Unit = typeof fetchQueueItems.$inferInsert;

/** A unit due an hour ago, of `kind` and `season`, at `priority`. */
const due = (kind: Unit['kind'], season: string | null, priority: Unit['priority']): Unit => ({
  statsSource: SOURCE,
  kind,
  season,
  priority,
  nextAttemptAt: new Date(NOW - HOUR),
  requestedAt: new Date(NOW - HOUR),
});

describe('the leases of the fetch queue', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Writes the units, in this order, then leases the next one at `at`: its kind and season. */
  const leased = async (units: readonly Unit[], at = NOW) => {
    if (units.length > 0) {
      await db.insert(fetchQueueItems).values([...units]);
    }
    const unit = await leaseNext(db, at, CURRENT);
    return unit === undefined ? undefined : `${unit.kind} ${unit.season ?? '-'}`;
  };
  /** Leases the next of these units alone, the queue emptied first. */
  const firstOf = async (units: readonly Unit[]) => {
    await db.delete(fetchQueueItems).where(isNotNull(fetchQueueItems.id));
    return leased(units);
  };
  const leases = async () =>
    db
      .select({ kind: fetchQueueItems.kind, leaseExpiresAt: fetchQueueItems.leaseExpiresAt })
      .from(fetchQueueItems)
      .orderBy(asc(fetchQueueItems.id));

  it('[TRV-30] holds the unit it leases for the function limit, so that a run at the same time never reads it too', async () => {
    await expect(leased([due('season_games', CURRENT, 3)])).resolves.toBe(
      `season_games ${CURRENT}`,
    );
    await expect(leases()).resolves.toStrictEqual([
      { kind: 'season_games', leaseExpiresAt: new Date(NOW + LEASE_MS) },
    ]);
    await expect(leased([], toEpochMs(NOW + LEASE_MS - 1))).resolves.toBeUndefined();
    await expect(leased([], toEpochMs(NOW + LEASE_MS))).resolves.toBe(`season_games ${CURRENT}`);
  });

  it("[STA-40] reads a season's games before its box scores of the same level, enqueued after them", async () => {
    await expect(
      leased([due('season_box_scores', CURRENT, 3), due('season_games', CURRENT, 3)]),
    ).resolves.toBe(`season_games ${CURRENT}`);
  });

  it('[JOU-13] [STA-40] holds the player file for the due box scores of the current season only', async () => {
    const records = due('player_records', null, 1);
    const notDue = { nextAttemptAt: new Date(NOW + MINUTE) };

    await expect(firstOf([due('season_box_scores', CURRENT, 5), records])).resolves.toBe(
      `season_box_scores ${CURRENT}`,
    );
    await expect(firstOf([due('season_games', CURRENT, 5), records])).resolves.toBe(
      'player_records -',
    );
    await expect(firstOf([due('season_box_scores', '2025-26', 5), records])).resolves.toBe(
      'player_records -',
    );
    await expect(
      firstOf([{ ...due('season_box_scores', CURRENT, 5), ...notDue }, records]),
    ).resolves.toBe('player_records -');
  });

  it('[TRV-30] leases no unit before its next attempt', async () => {
    const notDue = { nextAttemptAt: new Date(NOW + MINUTE) };

    await expect(
      leased([{ ...due('season_games', CURRENT, 1), ...notDue }]),
    ).resolves.toBeUndefined();
    await expect(leased([], toEpochMs(NOW + MINUTE))).resolves.toBe(`season_games ${CURRENT}`);
  });

  it('[STA-40] leases, of two units alike in level, season and kind, the one enqueued first', async () => {
    const refetch = { ...due('season_box_scores', CURRENT, 3), isManualRefetch: true };
    const regular = due('season_box_scores', CURRENT, 3);
    const leasedRefetch = async (units: readonly Unit[]) => {
      await db.delete(fetchQueueItems).where(isNotNull(fetchQueueItems.id));
      await db.insert(fetchQueueItems).values([...units]);
      const unit = await leaseNext(db, NOW, CURRENT);
      return unit?.isManualRefetch;
    };

    await expect(leasedRefetch([refetch, regular])).resolves.toBe(true);
    await expect(leasedRefetch([regular, refetch])).resolves.toBe(false);
  });

  it('[CL-STA-22] [TRV-29] deletes the unit it is given, and no other', async () => {
    const rows = await db
      .insert(fetchQueueItems)
      .values([due('season_games', '2023-24', 5), due('season_games', '2025-26', 4)])
      .returning();

    await db.transaction(async (tx) => {
      for (const unit of rows.slice(0, 1)) {
        await deleteUnit(tx, { ...unit, kind: 'season_games' });
      }
    });
    await expect(
      db.select().from(fetchQueueItems).orderBy(asc(fetchQueueItems.id)),
    ).resolves.toStrictEqual(rows.slice(1));
  });

  it('[STA-40] leaves the publication probe unleased, whatever its level, and leases the unit after it', async () => {
    await expect(
      leased([due('publication_probe', null, 1), due('season_players', '2024-25', 5)]),
    ).resolves.toBe('season_players 2024-25');
    await expect(leases()).resolves.toStrictEqual([
      { kind: 'publication_probe', leaseExpiresAt: null },
      { kind: 'season_players', leaseExpiresAt: new Date(NOW + LEASE_MS) },
    ]);
  });
});
