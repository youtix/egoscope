import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, expectTypeOf, it } from 'vitest';

import {
  backtestRequests,
  createTestDatabase,
  events,
  eventSources,
  followedPlayers,
  imports,
  playerStatusChanges,
  statsSourceMappings,
} from '@/lib/db';
import { deleteHistorical } from '@/lib/events';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { insertPlayer } from '../factories/players';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { ownProfiledPlayer } from './own-profiled-player';

import type { JsonValue } from '../instance-scenario';
import type { OwnProfiledPlayer } from './own-profiled-player';
import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
// The keys of two instances, as two tests would have them.
const A = '188785e9f1';
const B = 'd97933a0b4';
// An identifier that the database generates, whatever its value.
const AN_ID: unknown = expect.any(Number);
const A_UUID: unknown = expect.any(String);

/** Every row of the instance that `written` answers, read as the database holds it. */
async function rowsOf(db: Database, written: OwnProfiledPlayer) {
  const playerId = written.player.id;
  return {
    player: await db.select().from(followedPlayers).where(eq(followedPlayers.id, playerId)),
    mappings: await db
      .select()
      .from(statsSourceMappings)
      .where(eq(statsSourceMappings.playerId, playerId)),
    statusChanges: await db
      .select()
      .from(playerStatusChanges)
      .where(eq(playerStatusChanges.playerId, playerId)),
    requests: await db
      .select()
      .from(backtestRequests)
      .where(eq(backtestRequests.playerId, playerId)),
    imports: await db.select().from(imports).where(eq(imports.playerId, playerId)),
    events: await db.select().from(events).where(eq(events.playerId, playerId)),
    sources: await db
      .select()
      .from(eventSources)
      .where(eq(eventSources.playerEventId, written.event.id)),
  };
}

describe('ownProfiledPlayer', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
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
    expectTypeOf<OwnProfiledPlayer>().toExtend<JsonValue>();
    expectTypeOf(ownProfiledPlayer.write).returns.resolves.toEqualTypeOf<OwnProfiledPlayer>();
  });

  it('writes a paused profiled player named with the key, his request imported, one historical media storm and its source, and answers what it wrote', async () => {
    const written = await ownProfiledPlayer.write(db, A);

    expect(written).toStrictEqual({
      player: { id: A_UUID, name: 'Wystan Fairlow 188785e9f1', status: 'paused' },
      request: { id: AN_ID, reference: 'REQ-2026-0001' },
      imported: { id: AN_ID, sequenceNumber: 1 },
      eventType: { id: 'media-storm', name: 'Media storm' },
      event: {
        id: AN_ID,
        description: 'Every outlet covered the player on the same day, instance 188785e9f1.',
        referenceDateOn: '2024-11-20',
      },
      source: {
        id: AN_ID,
        url: 'https://news.example.com/own-profiled-player/188785e9f1',
        outlet: 'Courtside Daily',
        title: 'A day of wide coverage',
      },
    });
    await expect(rowsOf(db, written)).resolves.toMatchObject({
      player: [{ displayName: written.player.name, status: 'paused' }],
      requests: [
        { id: written.request.id, reference: written.request.reference, status: 'imported' },
      ],
      imports: [
        { id: written.imported.id, sequenceNumber: 1, backtestRequestId: written.request.id },
      ],
      events: [
        {
          id: written.event.id,
          origin: 'historical',
          eventTypeId: 'media-storm',
          originImportId: written.imported.id,
          description: written.event.description,
          referenceDateOn: '2024-11-20',
        },
      ],
      sources: [
        {
          id: written.source.id,
          position: 1,
          url: written.source.url,
          cleanedUrl: written.source.url,
          outlet: 'Courtside Daily',
          title: 'A day of wide coverage',
          publicationDateOn: '2024-11-20',
          addedByImportId: written.imported.id,
        },
      ],
    });
  });

  it('says whether the instance of a key exists: after its write, and only for its key', async () => {
    await expect(ownProfiledPlayer.exists(db, A)).resolves.toBe(false);

    await ownProfiledPlayer.write(db, A);

    await expect(ownProfiledPlayer.exists(db, A)).resolves.toBe(true);
    await expect(ownProfiledPlayer.exists(db, B)).resolves.toBe(false);
  });

  it('lets a test delete the event of its instance without touching any row of another', async () => {
    const mine = await ownProfiledPlayer.write(db, A);
    const theirs = await ownProfiledPlayer.write(db, B);
    const before = await rowsOf(db, theirs);

    await expect(
      db.transaction(async (tx) =>
        deleteHistorical(tx, mine.event.id, {
          reason: 'duplicate',
          detail: null,
          expectedVersion: 1,
        }),
      ),
    ).resolves.toMatchObject({ ok: true });

    await expect(
      db.select().from(events).where(eq(events.id, mine.event.id)),
    ).resolves.toStrictEqual([]);
    await expect(
      db.select().from(eventSources).where(eq(eventSources.id, mine.source.id)),
    ).resolves.toStrictEqual([]);
    await expect(rowsOf(db, theirs)).resolves.toStrictEqual(before);
    expect(Object.values(before).map((rows) => rows.length)).toStrictEqual([1, 1, 1, 1, 1, 1, 1]);
  });

  it('takes no place among the active players: their count stays as it was', async () => {
    await insertPlayer(db);
    const active = async () =>
      db
        .select({ id: followedPlayers.id })
        .from(followedPlayers)
        .where(eq(followedPlayers.status, 'active'));
    await expect(active()).resolves.toHaveLength(1);

    await ownProfiledPlayer.write(db, A);
    await ownProfiledPlayer.write(db, B);

    await expect(active()).resolves.toHaveLength(1);
    await expect(db.select().from(followedPlayers)).resolves.toHaveLength(3);
  });
});
