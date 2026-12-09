import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, expectTypeOf, it } from 'vitest';

import {
  backtestRequests,
  backtestRequestTypes,
  createTestDatabase,
  eventTypes,
  followedPlayers,
  playerStatusChanges,
} from '@/lib/db';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { insertPlayer } from '../factories/players';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { ownBereavementRequestToDo } from './own-bereavement-request-to-do';

import type { JsonValue } from '../instance-scenario';
import type { OwnBereavementRequestToDo } from './own-bereavement-request-to-do';
import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
// The keys of two instances, as two tests would have them.
const A = '188785e9f1';
const B = 'd97933a0b4';
const AN_ID: unknown = expect.any(Number);
const A_UUID: unknown = expect.any(String);

/** Every row of the instance that `written` answers, read as the database holds it. */
async function rowsOf(db: Database, written: OwnBereavementRequestToDo) {
  const playerId = written.player.id;
  return {
    player: await db.select().from(followedPlayers).where(eq(followedPlayers.id, playerId)),
    statusChanges: await db
      .select()
      .from(playerStatusChanges)
      .where(eq(playerStatusChanges.playerId, playerId)),
    requests: await db
      .select()
      .from(backtestRequests)
      .where(eq(backtestRequests.playerId, playerId)),
    asked: await db
      .select()
      .from(backtestRequestTypes)
      .where(eq(backtestRequestTypes.backtestRequestId, written.request.id)),
  };
}

describe('ownBereavementRequestToDo', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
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
    expectTypeOf<OwnBereavementRequestToDo>().toExtend<JsonValue>();
    expectTypeOf(
      ownBereavementRequestToDo.write,
    ).returns.resolves.toEqualTypeOf<OwnBereavementRequestToDo>();
  });

  it('writes a paused player named with the key and his one request to do over the validated bereavement type, and answers what it wrote', async () => {
    const written = await ownBereavementRequestToDo.write(db, A);

    expect(written).toStrictEqual({
      player: { id: A_UUID, name: 'Alder Pennick 188785e9f1', status: 'paused' },
      request: {
        id: AN_ID,
        reference: 'REQ-2026-0001',
        startOn: '2023-10-24',
        endOn: '2026-11-08',
      },
      eventType: { id: 'bereavement', name: 'Death of a loved one' },
    });
    await expect(rowsOf(db, written)).resolves.toMatchObject({
      player: [{ displayName: 'Alder Pennick 188785e9f1', status: 'paused' }],
      statusChanges: [{ fromStatus: 'active', toStatus: 'paused' }],
      requests: [
        {
          id: written.request.id,
          kind: 'initial',
          trigger: 'manual_action',
          status: 'to_do',
          reference: 'REQ-2026-0001',
        },
      ],
      asked: [
        {
          eventTypeId: 'bereavement',
          periodStartOn: '2023-10-24',
          periodEndOn: '2026-11-08',
        },
      ],
    });
    await expect(
      db
        .select({
          id: eventTypes.id,
          status: eventTypes.status,
          version: eventTypes.currentVersionNumber,
        })
        .from(eventTypes)
        .where(eq(eventTypes.id, 'bereavement')),
    ).resolves.toStrictEqual([{ id: 'bereavement', status: 'validated', version: 1 }]);
  });

  it('says whether the instance of a key exists: after its write, and only for its key', async () => {
    await expect(ownBereavementRequestToDo.exists(db, A)).resolves.toBe(false);

    await ownBereavementRequestToDo.write(db, A);

    await expect(ownBereavementRequestToDo.exists(db, A)).resolves.toBe(true);
    await expect(ownBereavementRequestToDo.exists(db, B)).resolves.toBe(false);
  });

  it('gives each key its own player and request, over the one validated type, and leaves the rows of the first as they were', async () => {
    const mine = await ownBereavementRequestToDo.write(db, A);
    const before = await rowsOf(db, mine);

    const theirs = await ownBereavementRequestToDo.write(db, B);

    expect(theirs.player.id).not.toBe(mine.player.id);
    expect(theirs.request).toMatchObject({ reference: 'REQ-2026-0002' });
    await expect(rowsOf(db, mine)).resolves.toStrictEqual(before);
    await expect(
      db.select({ id: eventTypes.id }).from(eventTypes).where(eq(eventTypes.status, 'validated')),
    ).resolves.toStrictEqual([{ id: 'bereavement' }]);
  });

  it('takes no place among the active players: their count stays as it was', async () => {
    await insertPlayer(db);
    const active = async () =>
      db
        .select({ id: followedPlayers.id })
        .from(followedPlayers)
        .where(eq(followedPlayers.status, 'active'));
    await expect(active()).resolves.toHaveLength(1);

    await ownBereavementRequestToDo.write(db, A);
    await ownBereavementRequestToDo.write(db, B);

    await expect(active()).resolves.toHaveLength(1);
    await expect(db.select().from(followedPlayers)).resolves.toHaveLength(3);
  });
});
