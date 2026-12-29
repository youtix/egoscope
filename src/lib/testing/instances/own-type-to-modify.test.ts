import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, expectTypeOf, it } from 'vitest';

import {
  backtestCoveragePeriods,
  createTestDatabase,
  events,
  eventTypes,
  followedPlayers,
  typeSheetVersions,
} from '@/lib/db';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { insertPlayer } from '../factories/players';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { ownTypeToModify } from './own-type-to-modify';

import type { JsonValue } from '../instance-scenario';
import type { OwnTypeToModify } from './own-type-to-modify';
import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
// The keys of two instances, as two tests would have them.
const A = '3f0c2b9e71';
const B = 'a6d1e8c402';
const TYPE_ID = 'own-modify-3f0c2b9e71';
// An identifier that the database generates, whatever its value.
const AN_ID: unknown = expect.any(Number);
const A_UUID: unknown = expect.any(String);

describe('ownTypeToModify', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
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
    expectTypeOf<OwnTypeToModify>().toExtend<JsonValue>();
    expectTypeOf(ownTypeToModify.write).returns.resolves.toEqualTypeOf<OwnTypeToModify>();
  });

  it('[TAX-20] [TAX-23] writes a validated research type at version 1 and one event of its own player qualified under it, and answers what it wrote', async () => {
    const written = await ownTypeToModify.write(db, A);

    expect(written).toStrictEqual({
      eventType: { id: TYPE_ID, name: 'Practice walkout 3f0c2b9e71' },
      player: { id: A_UUID, name: 'Ansel Varrow 3f0c2b9e71', status: 'paused' },
      event: {
        id: AN_ID,
        description: 'The player left practice before its end, instance 3f0c2b9e71.',
      },
    });
    await expect(
      db
        .select({
          status: eventTypes.status,
          version: eventTypes.currentVersionNumber,
          derivation: eventTypes.calendarDerivation,
        })
        .from(eventTypes)
        .where(eq(eventTypes.id, TYPE_ID)),
    ).resolves.toStrictEqual([{ status: 'validated', version: 1, derivation: null }]);
    await expect(
      db
        .select({ version: typeSheetVersions.versionNumber })
        .from(typeSheetVersions)
        .where(eq(typeSheetVersions.eventTypeId, TYPE_ID)),
    ).resolves.toStrictEqual([{ version: 1 }]);
    await expect(
      db
        .select({
          playerId: events.playerId,
          typeId: events.eventTypeId,
          sheetTypeId: events.sheetEventTypeId,
          sheetVersion: events.sheetVersionNumber,
          typeLink: events.typeLinkMark,
        })
        .from(events)
        .where(eq(events.eventTypeId, TYPE_ID)),
    ).resolves.toStrictEqual([
      {
        playerId: written.player.id,
        typeId: TYPE_ID,
        sheetTypeId: TYPE_ID,
        sheetVersion: 1,
        typeLink: null,
      },
    ]);
    await expect(
      db
        .select({ typeId: backtestCoveragePeriods.eventTypeId })
        .from(backtestCoveragePeriods)
        .where(eq(backtestCoveragePeriods.eventTypeId, TYPE_ID)),
    ).resolves.toStrictEqual([{ typeId: TYPE_ID }]);
  });

  it('says whether the instance of a key exists: after its write, and only for its key', async () => {
    await expect(ownTypeToModify.exists(db, A)).resolves.toBe(false);

    await ownTypeToModify.write(db, A);

    await expect(ownTypeToModify.exists(db, A)).resolves.toBe(true);
    await expect(ownTypeToModify.exists(db, B)).resolves.toBe(false);
  });

  it('takes no place among the active players: their count stays as it was', async () => {
    await insertPlayer(db);
    const active = async () =>
      db
        .select({ id: followedPlayers.id })
        .from(followedPlayers)
        .where(eq(followedPlayers.status, 'active'));

    await ownTypeToModify.write(db, A);
    await ownTypeToModify.write(db, B);

    await expect(active()).resolves.toHaveLength(1);
    await expect(db.select().from(followedPlayers)).resolves.toHaveLength(3);
  });
});
