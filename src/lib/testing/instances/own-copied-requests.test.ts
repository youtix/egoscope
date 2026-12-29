import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, expectTypeOf, it } from 'vitest';

import { inProgress } from '@/lib/backtests';
import { backtestRequests, createTestDatabase, followedPlayers } from '@/lib/db';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { insertPlayer } from '../factories/players';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { ownCopiedRequests } from './own-copied-requests';

import type { JsonValue } from '../instance-scenario';
import type { OwnCopiedRequests } from './own-copied-requests';
import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2030, 1, 8, 9));
// The keys of two instances, as two tests would have them.
const A = '188785e9f1';
const B = 'd97933a0b4';
// An identifier that the database generates, whatever its value.
const AN_ID: unknown = expect.any(Number);
const A_UUID: unknown = expect.any(String);

/** The request numbered `id`, as the database holds it. */
async function requestOf(db: Database, id: number) {
  return db.select().from(backtestRequests).where(eq(backtestRequests.id, id));
}

describe('ownCopiedRequests', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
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
    expectTypeOf<OwnCopiedRequests>().toExtend<JsonValue>();
    expectTypeOf(ownCopiedRequests.write).returns.resolves.toEqualTypeOf<OwnCopiedRequests>();
  });

  it('writes two paused players named with the key, a request to do for each, both prompts copied at the same instant, and answers what it wrote', async () => {
    const written = await ownCopiedRequests.write(db, A);

    expect(written).toStrictEqual({
      first: {
        player: { id: A_UUID, name: 'Corvin Haldane 188785e9f1' },
        request: { id: AN_ID, reference: 'REQ-2026-0001' },
      },
      second: {
        player: { id: A_UUID, name: 'Maren Oakhurst 188785e9f1' },
        request: { id: AN_ID, reference: 'REQ-2026-0002' },
      },
    });
    expect(written.second.request.id).toBeGreaterThan(written.first.request.id);
    for (const { player, request } of [written.first, written.second]) {
      await expect(requestOf(db, request.id)).resolves.toMatchObject([
        { playerId: player.id, status: 'to_do', lastCopiedAt: new Date(AT) },
      ]);
    }
    await expect(
      db.select({ status: followedPlayers.status }).from(followedPlayers),
    ).resolves.toStrictEqual([{ status: 'paused' }, { status: 'paused' }]);
  });

  it('puts the request written second in progress, with the first as the other one, on equal copy instants', async () => {
    const written = await ownCopiedRequests.write(db, A);

    await expect(inProgress(db)).resolves.toMatchObject({
      id: written.second.request.id,
      reference: written.second.request.reference,
      lastCopiedAt: AT,
      otherCount: 1,
    });
  });

  it('says whether the instance of a key exists: after its write, and only for its key', async () => {
    await expect(ownCopiedRequests.exists(db, A)).resolves.toBe(false);

    await ownCopiedRequests.write(db, A);

    await expect(ownCopiedRequests.exists(db, A)).resolves.toBe(true);
    await expect(ownCopiedRequests.exists(db, B)).resolves.toBe(false);
  });

  it('writes a second instance beside the first, each under its own names and references', async () => {
    const mine = await ownCopiedRequests.write(db, A);
    const theirs = await ownCopiedRequests.write(db, B);

    expect(theirs.first.player.name).toBe('Corvin Haldane d97933a0b4');
    expect(theirs.second.request.reference).toBe('REQ-2026-0004');
    expect(mine.first.request.reference).toBe('REQ-2026-0001');
  });

  it('takes no place among the active players: their count stays as it was', async () => {
    await insertPlayer(db);

    await ownCopiedRequests.write(db, A);

    await expect(
      db
        .select({ id: followedPlayers.id })
        .from(followedPlayers)
        .where(eq(followedPlayers.status, 'active')),
    ).resolves.toHaveLength(1);
  });
});
