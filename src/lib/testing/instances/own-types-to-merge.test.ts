import { asc, eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, expectTypeOf, it } from 'vitest';

import {
  backtestCoveragePeriods,
  createTestDatabase,
  events,
  eventTypes,
  followedPlayers,
  typeSheetVersions,
} from '@/lib/db';

import { applySeed } from '../seed';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { ownTypesToMerge } from './own-types-to-merge';

import type { JsonValue } from '../instance-scenario';
import type { OwnTypesToMerge } from './own-types-to-merge';
import type { Database } from '@/lib/db';

// The keys of two instances, as two tests would have them.
const A = '3f0c2b9e71';
const B = 'a6d1e8c402';
const NAME = 'own-types-to-merge';
// An identifier that the database generates, whatever its value.
const AN_ID: unknown = expect.any(Number);
const A_UUID: unknown = expect.any(String);
const TYPES_OF_A = [
  { id: 'locker-room-rift-3f0c2b9e71', name: 'Locker room rift 3f0c2b9e71' },
  { id: 'public-feud-3f0c2b9e71', name: 'Public feud 3f0c2b9e71' },
  { id: 'contract-standoff-3f0c2b9e71', name: 'Contract standoff 3f0c2b9e71' },
];
const TYPE_IDS_OF_A = TYPES_OF_A.map((type) => type.id);

/** The types of `typeIds` in `db`, as the merge reads them. */
async function typesIn(db: Database, typeIds: readonly string[]) {
  return db
    .select({
      id: eventTypes.id,
      name: eventTypes.name,
      status: eventTypes.status,
      origin: eventTypes.origin,
      calendarDerivation: eventTypes.calendarDerivation,
      currentVersionNumber: eventTypes.currentVersionNumber,
    })
    .from(eventTypes)
    .where(inArray(eventTypes.id, [...typeIds]))
    .orderBy(asc(eventTypes.name));
}

/** How many rows of the instance's tables `db` holds. */
async function rowCounts(db: Database) {
  const [types, versions, players, playerEvents] = await Promise.all([
    db.select({ id: eventTypes.id }).from(eventTypes),
    db.select({ id: typeSheetVersions.id }).from(typeSheetVersions),
    db.select({ id: followedPlayers.id }).from(followedPlayers),
    db.select({ id: events.id }).from(events),
  ]);
  return {
    types: types.length,
    versions: versions.length,
    players: players.length,
    events: playerEvents.length,
  };
}

describe('ownTypesToMerge', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    return database.close;
  }, DATABASE_TEST_TIMEOUT_MS);

  it('answers a value that JSON writes as it is', () => {
    expectTypeOf<OwnTypesToMerge>().toExtend<JsonValue>();
    expectTypeOf(ownTypesToMerge.write).returns.resolves.toEqualTypeOf<OwnTypesToMerge>();
  });

  it('[TAX-27] [CL-TAX-20] writes three validated research types named with the key, each with its first sheet version, and answers what it wrote', async () => {
    const written = await ownTypesToMerge.write(db, A);

    expect(written).toStrictEqual({
      types: TYPES_OF_A,
      player: { id: A_UUID, name: 'Halvard Quillon 3f0c2b9e71', status: 'paused' },
      events: [
        {
          id: AN_ID,
          typeId: TYPE_IDS_OF_A[0],
          description: 'The player was at odds with his team on 2024-01-12, instance 3f0c2b9e71.',
        },
        {
          id: AN_ID,
          typeId: TYPE_IDS_OF_A[0],
          description: 'The player was at odds with his team on 2024-12-03, instance 3f0c2b9e71.',
        },
        {
          id: AN_ID,
          typeId: TYPE_IDS_OF_A[1],
          description: 'The player was at odds with his team on 2025-03-18, instance 3f0c2b9e71.',
        },
      ],
    });
    await expect(typesIn(db, TYPE_IDS_OF_A)).resolves.toStrictEqual(
      [TYPES_OF_A[2], TYPES_OF_A[0], TYPES_OF_A[1]].map((type) => ({
        ...type,
        status: 'validated',
        origin: 'scoping',
        calendarDerivation: null,
        currentVersionNumber: 1,
      })),
    );
    await expect(
      db
        .select({ typeId: typeSheetVersions.eventTypeId, number: typeSheetVersions.versionNumber })
        .from(typeSheetVersions)
        .where(inArray(typeSheetVersions.eventTypeId, TYPE_IDS_OF_A))
        .orderBy(asc(typeSheetVersions.id)),
    ).resolves.toStrictEqual(TYPE_IDS_OF_A.map((typeId) => ({ typeId, number: 1 })));
  });

  it('[TAX-27] writes the historical events of the first two types for the paused player, and no coverage', async () => {
    const written = await ownTypesToMerge.write(db, A);

    await expect(
      db
        .select({
          typeId: events.eventTypeId,
          origin: events.origin,
          on: events.referenceDateOn,
          version: events.sheetVersionNumber,
        })
        .from(events)
        .where(eq(events.playerId, written.player.id))
        .orderBy(asc(events.id)),
    ).resolves.toStrictEqual([
      { typeId: TYPE_IDS_OF_A[0], origin: 'historical', on: '2024-01-12', version: 1 },
      { typeId: TYPE_IDS_OF_A[0], origin: 'historical', on: '2024-12-03', version: 1 },
      { typeId: TYPE_IDS_OF_A[1], origin: 'historical', on: '2025-03-18', version: 1 },
    ]);
    await expect(
      db
        .select({ status: followedPlayers.status })
        .from(followedPlayers)
        .where(eq(followedPlayers.id, written.player.id)),
    ).resolves.toStrictEqual([{ status: 'paused' }]);
    await expect(db.select().from(backtestCoveragePeriods)).resolves.toStrictEqual([]);
  });

  it('says whether the instance of a key exists: after its write, and only for its key', async () => {
    await expect(ownTypesToMerge.exists(db, A)).resolves.toBe(false);

    await ownTypesToMerge.write(db, A);

    await expect(ownTypesToMerge.exists(db, A)).resolves.toBe(true);
    await expect(ownTypesToMerge.exists(db, B)).resolves.toBe(false);
  });

  it('writes the types of two keys apart, and adds nothing at a second seed under the same key', async () => {
    await expect(applySeed(db, { scenarios: [NAME], instance: A })).resolves.toMatchObject({
      ok: true,
    });
    const once = await rowCounts(db);

    await expect(applySeed(db, { scenarios: [NAME], instance: A })).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'instance_exists', instance: A, names: [NAME] },
    });
    await expect(rowCounts(db)).resolves.toStrictEqual(once);
    await expect(applySeed(db, { scenarios: [NAME], instance: B })).resolves.toMatchObject({
      ok: true,
    });
    await expect(rowCounts(db)).resolves.toStrictEqual({
      types: once.types + TYPES_OF_A.length,
      versions: once.versions + TYPES_OF_A.length,
      players: once.players + 1,
      events: once.events + 3,
    });
  });
});
