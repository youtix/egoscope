import { eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, expectTypeOf, it } from 'vitest';

import { isProfiled, proposedSupplements } from '@/lib/backtests';
import {
  backtestCoveragePeriods,
  backtestRequests,
  createTestDatabase,
  eventTypes,
  followedPlayers,
  imports,
} from '@/lib/db';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { ownBacktestBlock } from './own-backtest-block';

import type { JsonValue } from '../instance-scenario';
import type { OwnBacktestBlock } from './own-backtest-block';
import type { Database } from '@/lib/db';

// Friday 20 November 2026, 09:00 in Paris, the day of the writes and of the reads.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
// The keys of two instances, as two tests would have them.
const A = '188785e9f1';
const B = 'd97933a0b4';
// An identifier that the database generates, whatever its value.
const AN_ID: unknown = expect.any(Number);
const A_UUID: unknown = expect.any(String);

/** The rows of the instance that `written` answers, read as the database holds them. */
async function rowsOf(db: Database, written: OwnBacktestBlock) {
  const ids = [written.withoutBacktest.id, written.profiled.id];
  return {
    players: await db
      .select({ name: followedPlayers.displayName, status: followedPlayers.status })
      .from(followedPlayers)
      .where(inArray(followedPlayers.id, ids))
      .orderBy(followedPlayers.displayName),
    requests: await db
      .select({ playerId: backtestRequests.playerId, status: backtestRequests.status })
      .from(backtestRequests)
      .where(inArray(backtestRequests.playerId, ids)),
    imports: await db
      .select({ playerId: imports.playerId })
      .from(imports)
      .where(inArray(imports.playerId, ids)),
    coverage: await db
      .select({
        eventTypeId: backtestCoveragePeriods.eventTypeId,
        startOn: backtestCoveragePeriods.startOn,
        endOn: backtestCoveragePeriods.endOn,
      })
      .from(backtestCoveragePeriods)
      .where(inArray(backtestCoveragePeriods.playerId, ids)),
  };
}

describe('ownBacktestBlock', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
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
    expectTypeOf<OwnBacktestBlock>().toExtend<JsonValue>();
    expectTypeOf(ownBacktestBlock.write).returns.resolves.toEqualTypeOf<OwnBacktestBlock>();
  });

  it('writes a paused player without backtest and a paused profiled one whose import covered his request up to a season’s end, and answers what it wrote', async () => {
    const written = await ownBacktestBlock.write(db, A);

    expect(written).toStrictEqual({
      withoutBacktest: { id: A_UUID, name: 'Corwin Halloway 188785e9f1', status: 'paused' },
      profiled: { id: A_UUID, name: 'Ivo Brannick 188785e9f1', status: 'paused' },
      request: { id: AN_ID, reference: 'REQ-2026-0001' },
      eventType: { id: 'media-storm', name: 'Media storm' },
      firstUncoveredOn: '2025-07-01',
    });
    await expect(rowsOf(db, written)).resolves.toStrictEqual({
      players: [
        { name: 'Corwin Halloway 188785e9f1', status: 'paused' },
        { name: 'Ivo Brannick 188785e9f1', status: 'paused' },
      ],
      requests: [{ playerId: written.profiled.id, status: 'imported' }],
      imports: [{ playerId: written.profiled.id }],
      coverage: [{ eventTypeId: 'media-storm', startOn: '2023-10-24', endOn: '2025-06-30' }],
    });
    await expect(isProfiled(db, written.withoutBacktest.id)).resolves.toBe(false);
    await expect(isProfiled(db, written.profiled.id)).resolves.toBe(true);
  });

  it('[BKT-06] [CL-BKT-07] gives the profiled player, and him alone, the supplement after his incomplete import, from the first uncovered day', async () => {
    const written = await ownBacktestBlock.write(db, A);

    await expect(proposedSupplements(db, { playerId: written.profiled.id })).resolves.toStrictEqual(
      [
        {
          player: { id: written.profiled.id, displayName: 'Ivo Brannick 188785e9f1' },
          offer: { action: 'create' },
          proposal: 'incomplete_import',
          importId: AN_ID,
          types: [
            {
              eventType: { id: 'media-storm', name: 'Media storm' },
              firstUncoveredOn: '2025-07-01',
            },
          ],
        },
      ],
    );
    await expect(
      proposedSupplements(db, { playerId: written.withoutBacktest.id }),
    ).resolves.toStrictEqual([]);
  });

  it('says whether the instance of a key exists: after its write, and only for its key', async () => {
    await expect(ownBacktestBlock.exists(db, A)).resolves.toBe(false);

    await ownBacktestBlock.write(db, A);

    await expect(ownBacktestBlock.exists(db, A)).resolves.toBe(true);
    await expect(ownBacktestBlock.exists(db, B)).resolves.toBe(false);
  });

  it('writes a second instance beside the first under its own names, reading the media storm unchanged', async () => {
    await ownBacktestBlock.write(db, A);
    const before = await db.select().from(eventTypes).where(eq(eventTypes.id, 'media-storm'));

    const theirs = await ownBacktestBlock.write(db, B);

    expect(theirs).toMatchObject({
      withoutBacktest: { name: 'Corwin Halloway d97933a0b4' },
      profiled: { name: 'Ivo Brannick d97933a0b4' },
      request: { reference: 'REQ-2026-0002' },
    });
    await expect(
      db.select().from(eventTypes).where(eq(eventTypes.id, 'media-storm')),
    ).resolves.toStrictEqual(before);
    await expect(db.select().from(followedPlayers)).resolves.toHaveLength(4);
  });
});
