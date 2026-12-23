import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, expectTypeOf, it } from 'vitest';

import { createTestDatabase, exposureCounts, followedPlayers } from '@/lib/db';
import { detectedEvents, exposure } from '@/lib/detection';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { setOwnerParam } from '../factories/params';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { ownPlayerDetectedBlock } from './own-player-detected-block';

import type { JsonValue } from '../instance-scenario';
import type { OwnPlayerDetectedBlock } from './own-player-detected-block';
import type { Database } from '@/lib/db';

// 20 November 2026, 03:00 UTC: 04:00 on the 20th in Paris, 22:00 on the 19th in New York.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 3));
const HOUR_MS = 3_600_000;
// The keys of two instances, as two tests would have them.
const A = '188785e9f1';
const B = 'd97933a0b4';

/** The counts of the player, by day. */
async function countsOf(db: Database, playerId: string) {
  return db
    .select({ day: exposureCounts.countedOn, articles: exposureCounts.articleCount })
    .from(exposureCounts)
    .where(eq(exposureCounts.playerId, playerId))
    .orderBy(asc(exposureCounts.countedOn));
}

describe('ownPlayerDetectedBlock', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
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

  it('answers a value that JSON writes as it is', () => {
    expectTypeOf<OwnPlayerDetectedBlock>().toExtend<JsonValue>();
    expectTypeOf(
      ownPlayerDetectedBlock.write,
    ).returns.resolves.toEqualTypeOf<OwnPlayerDetectedBlock>();
  });

  it('[JOU-03] [DET-57] writes a paused player with counts 1, 10 and 45 days before the owner’s day, and answers the 12 articles the indicator shows over its 30 days', async () => {
    const written = await ownPlayerDetectedBlock.write(db, A);

    expect(written).toMatchObject({
      player: { name: 'Orrin Pellew 188785e9f1', status: 'paused' },
      eventType: { id: 'media-storm', name: 'Media storm' },
      exposure: { articleCount: 12, windowDays: 30 },
    });
    await expect(countsOf(db, written.player.id)).resolves.toStrictEqual([
      { day: '2026-10-06', articles: 100 },
      { day: '2026-11-10', articles: 7 },
      { day: '2026-11-19', articles: 5 },
    ]);
    await expect(exposure(db, written.player.id)).resolves.toBe(12);
    await expect(
      db
        .select({ status: followedPlayers.status })
        .from(followedPlayers)
        .where(eq(followedPlayers.id, written.player.id)),
    ).resolves.toStrictEqual([{ status: 'paused' }]);
  });

  it('[JOU-03] counts the days in the owner’s zone, and answers what the indicator shows over the period in force', async () => {
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
    await setOwnerParam(db, 'players.exposureWindowDays', 5);

    const written = await ownPlayerDetectedBlock.write(db, A);

    expect(written.exposure).toStrictEqual({ articleCount: 5, windowDays: 5 });
    await expect(countsOf(db, written.player.id)).resolves.toStrictEqual([
      { day: '2026-10-05', articles: 100 },
      { day: '2026-11-09', articles: 7 },
      { day: '2026-11-18', articles: 5 },
    ]);
    await expect(exposure(db, written.player.id)).resolves.toBe(5);
  });

  it('[JOU-03] leaves out of the answer the count of exactly the period’s length ago, which the indicator leaves out too', async () => {
    await setOwnerParam(db, 'players.exposureWindowDays', 10);

    const written = await ownPlayerDetectedBlock.write(db, A);

    expect(written.exposure).toStrictEqual({ articleCount: 5, windowDays: 10 });
    await expect(exposure(db, written.player.id)).resolves.toBe(5);
  });

  it('[JOU-26] [DET-43] [DET-25] [DET-32] writes the three detected events that the block lists, newest first: the model’s with its mark, the dismissed one and the owner’s', async () => {
    const written = await ownPlayerDetectedBlock.write(db, A);

    const page = await detectedEvents(db, { playerId: written.player.id });

    expect(page.hasNextPage).toBe(false);
    expect(page.items).toMatchObject([
      {
        id: written.modelEvent.id,
        createdAt: AT - HOUR_MS,
        status: 'detected',
        detectionConfidence: 88,
        classificationOrigin: 'model',
        dismissal: null,
        marks: ['dating_to_verify'],
      },
      {
        id: written.dismissedEvent.id,
        createdAt: AT - 2 * HOUR_MS,
        status: 'dismissed',
        detectionConfidence: 70,
        classificationOrigin: 'model',
        dismissal: { reason: 'old_fact', at: AT, isPostTipOff: false },
        marks: [],
      },
      {
        id: written.ownEvent.id,
        createdAt: AT - 3 * HOUR_MS,
        status: 'detected',
        detectionConfidence: null,
        classificationOrigin: 'user',
        dismissal: null,
        marks: [],
      },
    ]);
    expect(written.modelEvent.confidence).toBe(88);
    expect(written.dismissedEvent.confidence).toBe(70);
  });

  it('writes one instance per key, each with a player and rows of its own, and knows which keys it wrote', async () => {
    await expect(ownPlayerDetectedBlock.exists(db, A)).resolves.toBe(false);

    await ownPlayerDetectedBlock.write(db, A);
    const second = await ownPlayerDetectedBlock.write(db, B);

    await expect(
      Promise.all([ownPlayerDetectedBlock.exists(db, A), ownPlayerDetectedBlock.exists(db, B)]),
    ).resolves.toStrictEqual([true, true]);
    expect(second.player.name).toBe('Orrin Pellew d97933a0b4');
    const { items } = await detectedEvents(db, { playerId: second.player.id });
    expect(items).toHaveLength(3);
    await expect(exposure(db, second.player.id)).resolves.toBe(12);
  });
});
