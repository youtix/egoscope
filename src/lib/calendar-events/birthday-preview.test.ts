import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, events, followedPlayers, statsSourceMappings } from '@/lib/db';
import { err, ok } from '@/lib/result';
import {
  birthdayOnNextGameDay,
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertPlayer,
  insertUnmappedPlayer,
  insertWithdrawalFingerprint,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { previewBirthdayChange } from './birthday-preview';

import type { Database } from '@/lib/db';
import type { BirthdayGame } from '@/lib/testing';

// What the statistics source and the stored spans give, which a test takes away.
const reads = vi.hoisted(() => ({ isConfigured: true, hasSpans: true }));

vi.mock(import('@/lib/games'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    firstCoveredSeason: () =>
      reads.isConfigured ? original.firstCoveredSeason() : err({ kind: 'not_configured' } as const),
    seasonSpans: async (db) => (reads.hasSpans ? original.seasonSpans(db) : []),
  };
});

// 9 November 2026, noon UTC, after his birthday game of 26 October and the game of the 23rd.
const NOW = toEpochMs(Date.UTC(2026, 10, 9, 12));
const ON_THE_23RD = { month: 10, day: 23 };
const NO_GAME_DAY = { month: 1, day: 1 };
const NO_CHANGE = { eventsAdded: 0, casesAdded: 0, eventsDropped: 0, casesDropped: 0 };

describe('the preview of a birthday change', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let world: BirthdayGame;

  beforeEach(async () => {
    reads.isConfigured = true;
    reads.hasSpans = true;
    const restoreClock = installFakeClock(fixedClock(NOW));
    const database = await createTestDatabase();
    db = database.db;
    world = await birthdayOnNextGameDay(db);
    await insertBoxScores(db, { playerId: world.player.id, source: 'p01', season: '2026-27' });
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[CL-JOU-16] [CL-TAX-19] counts the events and cases that a new birthday adds and drops', async () => {
    await expect(previewBirthdayChange(db, world.player.id, ON_THE_23RD)).resolves.toStrictEqual(
      ok({ eventsAdded: 1, casesAdded: 1, eventsDropped: 1, casesDropped: 1 }),
    );
    await expect(previewBirthdayChange(db, world.player.id, null)).resolves.toStrictEqual(
      ok({ eventsAdded: 0, casesAdded: 0, eventsDropped: 1, casesDropped: 1 }),
    );
    await expect(
      previewBirthdayChange(db, world.player.id, { month: 10, day: 26 }),
    ).resolves.toStrictEqual(ok(NO_CHANGE));
  });

  it('[CL-SEN-25] counts no case for a dropped event that has none', async () => {
    await db.update(events).set({ caseId: null }).where(eq(events.id, world.event.id));

    await expect(previewBirthdayChange(db, world.player.id, NO_GAME_DAY)).resolves.toStrictEqual(
      ok({ eventsAdded: 0, casesAdded: 0, eventsDropped: 1, casesDropped: 0 }),
    );
  });

  it('[CL-DSN-06] counts no event that a withdrawal fingerprint on its game’s day blocks', async () => {
    const reference = toIsoDate('2026-10-23');
    await insertWithdrawalFingerprint(db, {
      playerId: world.player.id,
      eventTypeId: 'birthday',
      reference,
    });

    await expect(previewBirthdayChange(db, world.player.id, ON_THE_23RD)).resolves.toStrictEqual(
      ok({ eventsAdded: 0, casesAdded: 0, eventsDropped: 1, casesDropped: 1 }),
    );
  });

  it('[CL-JOU-16] [CL-TAX-19] counts nothing for a withdrawn or unmapped player, a source not configured or a season the spans cannot tell', async () => {
    const unmapped = await insertUnmappedPlayer(db, { displayName: 'An unmapped player' });
    await expect(previewBirthdayChange(db, unmapped.id, ON_THE_23RD)).resolves.toStrictEqual(
      ok(NO_CHANGE),
    );
    reads.hasSpans = false;
    await expect(previewBirthdayChange(db, world.player.id, ON_THE_23RD)).resolves.toStrictEqual(
      ok(NO_CHANGE),
    );
    reads.isConfigured = false;
    await expect(previewBirthdayChange(db, world.player.id, ON_THE_23RD)).resolves.toStrictEqual(
      ok(NO_CHANGE),
    );
    reads.isConfigured = true;
    reads.hasSpans = true;
    await db
      .update(followedPlayers)
      .set({ status: 'withdrawn' })
      .where(eq(followedPlayers.id, world.player.id));
    await expect(previewBirthdayChange(db, world.player.id, ON_THE_23RD)).resolves.toStrictEqual(
      ok(NO_CHANGE),
    );
  });

  it('[CL-TAX-18] [CL-TAX-19] counts nothing for a player with games whose statistics mapping is not established', async () => {
    // Another player keeps his mapping, so that the gate reads his own, not whether any exists.
    await insertPlayer(db, { source: 'p09' });
    await db.delete(statsSourceMappings).where(eq(statsSourceMappings.playerId, world.player.id));

    await expect(previewBirthdayChange(db, world.player.id, ON_THE_23RD)).resolves.toStrictEqual(
      ok(NO_CHANGE),
    );
  });

  it('[CL-JOU-16] refuses a player who is not followed', async () => {
    const unknown = '00000000-0000-4000-8000-000000000001';

    await expect(previewBirthdayChange(db, unknown, ON_THE_23RD)).resolves.toStrictEqual(
      err('player_not_found'),
    );
  });
});

describe(
  'the preview of a birthday change without a validated birthday type',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    it('[CL-TAX-20] counts nothing', async () => {
      onTestFinished(installFakeClock(fixedClock(NOW)));
      const database = await createTestDatabase();
      onTestFinished(database.close);
      const player = await insertPlayer(database.db);

      await expect(
        previewBirthdayChange(database.db, player.id, ON_THE_23RD),
      ).resolves.toStrictEqual(ok(NO_CHANGE));
    });
  },
);
