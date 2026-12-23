import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, expectTypeOf, it } from 'vitest';

import { createTestDatabase, eventTypes, typeSheetVersions } from '@/lib/db';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { ownTypeToWithdraw } from './own-type-to-withdraw';

import type { JsonValue } from '../instance-scenario';
import type { OwnTypeToWithdraw } from './own-type-to-withdraw';
import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
// The keys of two instances, as two tests would have them.
const A = '3f0c2b9e71';
const B = 'a6d1e8c402';

describe('ownTypeToWithdraw', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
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
    expectTypeOf<OwnTypeToWithdraw>().toExtend<JsonValue>();
    expectTypeOf(ownTypeToWithdraw.write).returns.resolves.toEqualTypeOf<OwnTypeToWithdraw>();
  });

  it('writes a validated research type named with the key, its sheet complete and its version 1 in force', async () => {
    const written = await ownTypeToWithdraw.write(db, A);

    expect(written).toStrictEqual({
      type: { id: 'courtside-quarrel-3f0c2b9e71', name: 'Courtside quarrel 3f0c2b9e71' },
    });
    await expect(
      db
        .select({
          status: eventTypes.status,
          origin: eventTypes.origin,
          definition: eventTypes.definition,
          datingRule: eventTypes.datingRule,
          version: eventTypes.currentVersionNumber,
        })
        .from(eventTypes)
        .where(eq(eventTypes.id, written.type.id)),
    ).resolves.toStrictEqual([
      {
        status: 'validated',
        origin: 'scoping',
        definition: 'A public quarrel between a player and a spectator during a game.',
        datingRule: 'The day of the game of the quarrel.',
        version: 1,
      },
    ]);
    await expect(
      db
        .select({ number: typeSheetVersions.versionNumber, kind: typeSheetVersions.kind })
        .from(typeSheetVersions)
        .where(eq(typeSheetVersions.eventTypeId, written.type.id)),
    ).resolves.toStrictEqual([{ number: 1, kind: 'validation' }]);
  });

  it('says whether the instance of a key exists: after its write, and only for its key', async () => {
    await expect(ownTypeToWithdraw.exists(db, A)).resolves.toBe(false);

    await ownTypeToWithdraw.write(db, A);

    await expect(ownTypeToWithdraw.exists(db, A)).resolves.toBe(true);
    await expect(ownTypeToWithdraw.exists(db, B)).resolves.toBe(false);
  });
});
