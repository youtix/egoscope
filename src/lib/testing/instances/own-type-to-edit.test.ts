import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, expectTypeOf, it } from 'vitest';

import { createTestDatabase, eventTypes, typeSheetVersions } from '@/lib/db';

import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { ownTypeToEdit } from './own-type-to-edit';

import type { JsonValue } from '../instance-scenario';
import type { OwnTypeToEdit } from './own-type-to-edit';
import type { Database } from '@/lib/db';

// The keys of two instances, as two tests would have them.
const A = '3f0c2b9e71';
const B = 'a6d1e8c402';
const DEFINITION = 'Wide coverage of one player by the press in a short time.';

describe('ownTypeToEdit', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    return database.close;
  }, DATABASE_TEST_TIMEOUT_MS);

  it('answers a value that JSON writes as it is', () => {
    expectTypeOf<OwnTypeToEdit>().toExtend<JsonValue>();
    expectTypeOf(ownTypeToEdit.write).returns.resolves.toEqualTypeOf<OwnTypeToEdit>();
  });

  it('[TAX-20] writes a proposal of its own, named with the key and with no version, and answers what it wrote', async () => {
    const written = await ownTypeToEdit.write(db, A);

    expect(written).toStrictEqual({
      eventType: {
        id: 'own-edit-3f0c2b9e71',
        name: 'Bench dispute 3f0c2b9e71',
        definition: DEFINITION,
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
        .where(eq(eventTypes.id, written.eventType.id)),
    ).resolves.toStrictEqual([{ status: 'proposed', version: null, derivation: null }]);
    await expect(
      db
        .select()
        .from(typeSheetVersions)
        .where(eq(typeSheetVersions.eventTypeId, written.eventType.id)),
    ).resolves.toStrictEqual([]);
  });

  it('says whether the instance of a key exists: after its write, and only for its key', async () => {
    await expect(ownTypeToEdit.exists(db, A)).resolves.toBe(false);

    await ownTypeToEdit.write(db, A);

    await expect(ownTypeToEdit.exists(db, A)).resolves.toBe(true);
    await expect(ownTypeToEdit.exists(db, B)).resolves.toBe(false);
  });
});
