import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, expectTypeOf, it } from 'vitest';

import {
  backtestRequests,
  backtestRequestTypes,
  createTestDatabase,
  followedPlayers,
  seasons,
} from '@/lib/db';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { insertPlayer } from '../factories/players';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { ownRequestToEdit } from './own-request-to-edit';

import type { JsonValue } from '../instance-scenario';
import type { OwnRequestToEdit } from './own-request-to-edit';
import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
// The keys of two instances, as two tests would have them.
const A = '3f0c2b9e71';
const B = 'a6d1e8c402';
// An identifier that the database generates, whatever its value.
const AN_ID: unknown = expect.any(Number);
const A_UUID: unknown = expect.any(String);

describe('ownRequestToEdit', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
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
    expectTypeOf<OwnRequestToEdit>().toExtend<JsonValue>();
    expectTypeOf(ownRequestToEdit.write).returns.resolves.toEqualTypeOf<OwnRequestToEdit>();
  });

  it('writes a paused player named with the key and his request to do over the media storm, and answers what it wrote', async () => {
    const written = await ownRequestToEdit.write(db, A);

    expect(written).toStrictEqual({
      player: { id: A_UUID, name: 'Corvin Ashdale 3f0c2b9e71', status: 'paused' },
      request: { id: AN_ID, reference: 'REQ-2026-0001' },
    });
    await expect(
      db.select().from(backtestRequests).where(eq(backtestRequests.playerId, written.player.id)),
    ).resolves.toMatchObject([
      { id: written.request.id, status: 'to_do', kind: 'initial', trigger: 'manual_action' },
    ]);
    await expect(
      db
        .select({
          eventTypeId: backtestRequestTypes.eventTypeId,
          startOn: backtestRequestTypes.periodStartOn,
          endOn: backtestRequestTypes.periodEndOn,
          isRequested: backtestRequestTypes.isRequested,
        })
        .from(backtestRequestTypes)
        .where(eq(backtestRequestTypes.backtestRequestId, written.request.id)),
    ).resolves.toStrictEqual([
      { eventTypeId: 'media-storm', startOn: '2023-10-24', endOn: '2026-11-08', isRequested: true },
    ]);
    await expect(db.select({ season: seasons.season }).from(seasons)).resolves.toStrictEqual([
      { season: '2026-27' },
    ]);
  });

  it('says whether the instance of a key exists: after its write, and only for its key', async () => {
    await expect(ownRequestToEdit.exists(db, A)).resolves.toBe(false);

    await ownRequestToEdit.write(db, A);

    await expect(ownRequestToEdit.exists(db, A)).resolves.toBe(true);
    await expect(ownRequestToEdit.exists(db, B)).resolves.toBe(false);
  });

  it('takes no place among the active players: their count stays as it was', async () => {
    await insertPlayer(db);
    const active = async () =>
      db
        .select({ id: followedPlayers.id })
        .from(followedPlayers)
        .where(eq(followedPlayers.status, 'active'));

    await ownRequestToEdit.write(db, A);
    await ownRequestToEdit.write(db, B);

    await expect(active()).resolves.toHaveLength(1);
    await expect(db.select().from(followedPlayers)).resolves.toHaveLength(3);
  });
});
