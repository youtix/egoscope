import { inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, expectTypeOf, it } from 'vitest';

import { createTestDatabase, eventTypes, typeSheetVersions } from '@/lib/db';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { ownTypesToValidate } from './own-types-to-validate';

import type { JsonValue } from '../instance-scenario';
import type { OwnTypesToValidate } from './own-types-to-validate';
import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
// The keys of two instances, as two tests would have them.
const A = '188785e9f1';
const B = 'd97933a0b4';

/** The rows of the three types that `written` answers, in its order. */
async function rowsOf(db: Database, written: OwnTypesToValidate) {
  const ids = [written.undated.id, written.research.id, written.calendarDerived.id];
  const rows = await db.select().from(eventTypes).where(inArray(eventTypes.id, ids));
  return ids.map((id) => rows.find((row) => row.id === id));
}

describe('ownTypesToValidate', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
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
    expectTypeOf<OwnTypesToValidate>().toExtend<JsonValue>();
    expectTypeOf(ownTypesToValidate.write).returns.resolves.toEqualTypeOf<OwnTypesToValidate>();
  });

  it('[CA-TAX-01] [CA-TAX-02] writes three proposals of the scoping named with the key, one without its dating rule, and answers what it wrote', async () => {
    const written = await ownTypesToValidate.write(db, A);

    expect(written).toStrictEqual({
      undated: { id: `undated-rumor-${A}`, name: `Undated rumor ${A}` },
      research: { id: `contract-dispute-${A}`, name: `Contract dispute ${A}` },
      calendarDerived: {
        id: `season-opener-birthday-${A}`,
        name: `Season opener birthday ${A}`,
      },
    });
    const [undated, research, calendarDerived] = await rowsOf(db, written);
    const proposal = { status: 'proposed', origin: 'scoping', currentVersionNumber: null };
    expect(undated).toMatchObject({ ...proposal, datingRule: null, calendarDerivation: null });
    expect(research).toMatchObject({
      ...proposal,
      datingRule: 'The day of the first article.',
      calendarDerivation: null,
      knownInAdvance: false,
    });
    expect(calendarDerived).toMatchObject({
      ...proposal,
      datingRule: 'The day of the birthday.',
      calendarDerivation: 'birthday',
      knownInAdvance: true,
    });
    expect(await db.select().from(typeSheetVersions)).toStrictEqual([]);
  });

  it('knows which instance it wrote, and writes another beside it', async () => {
    expect(await ownTypesToValidate.exists(db, A)).toBe(false);

    const first = await ownTypesToValidate.write(db, A);
    const second = await ownTypesToValidate.write(db, B);

    expect([
      await ownTypesToValidate.exists(db, A),
      await ownTypesToValidate.exists(db, B),
    ]).toStrictEqual([true, true]);
    const [firstRows, secondRows] = [await rowsOf(db, first), await rowsOf(db, second)];
    expect(secondRows.map((row) => row?.name)).toStrictEqual([
      `Undated rumor ${B}`,
      `Contract dispute ${B}`,
      `Season opener birthday ${B}`,
    ]);
    expect(firstRows.map((row) => row?.status)).toStrictEqual(['proposed', 'proposed', 'proposed']);
  });
});
