import { asc, eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, expectTypeOf, it } from 'vitest';

import {
  backtestRequests,
  cases,
  createTestDatabase,
  events,
  eventSources,
  followedPlayers,
  importEventOutcomes,
  imports,
  journalEntries,
  journalTechnicalDetails,
  sensitivityProfiles,
} from '@/lib/db';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { insertPlayer } from '../factories/players';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { ownBereavementEvent } from './own-bereavement-event';

import type { JsonValue } from '../instance-scenario';
import type { OwnBereavementEvent } from './own-bereavement-event';
import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
// The keys of two instances, as two tests would have them.
const A = '188785e9f1';
const B = 'd97933a0b4';
const AN_ID: unknown = expect.any(Number);
const A_UUID: unknown = expect.any(String);

/** Every row of the instance that `written` answers, read as the database holds it. */
async function rowsOf(db: Database, written: OwnBereavementEvent) {
  const playerId = written.player.id;
  const importId = written.imported.id;
  const eventIds = written.events.map(({ id }) => id);
  const entryIds = written.events.map(({ entryId }) => entryId);
  return {
    player: await db.select().from(followedPlayers).where(eq(followedPlayers.id, playerId)),
    requests: await db
      .select()
      .from(backtestRequests)
      .where(eq(backtestRequests.playerId, playerId)),
    imports: await db.select().from(imports).where(eq(imports.playerId, playerId)),
    events: await db
      .select()
      .from(events)
      .where(eq(events.playerId, playerId))
      .orderBy(asc(events.id)),
    sources: await db
      .select()
      .from(eventSources)
      .where(inArray(eventSources.playerEventId, eventIds))
      .orderBy(asc(eventSources.id)),
    outcomes: await db
      .select()
      .from(importEventOutcomes)
      .where(eq(importEventOutcomes.importId, importId))
      .orderBy(asc(importEventOutcomes.id)),
    cases: await db.select().from(cases).where(eq(cases.playerId, playerId)).orderBy(asc(cases.id)),
    named: await db
      .select()
      .from(journalEntries)
      .where(inArray(journalEntries.id, entryIds))
      .orderBy(asc(journalEntries.id)),
    playerEntries: await db
      .select()
      .from(journalEntries)
      .where(eq(journalEntries.playerId, playerId)),
    importEntries: await db
      .select()
      .from(journalEntries)
      .where(eq(journalEntries.importId, importId)),
    details: await db
      .select()
      .from(journalTechnicalDetails)
      .where(inArray(journalTechnicalDetails.journalEntryId, entryIds)),
    profiles: await db
      .select()
      .from(sensitivityProfiles)
      .where(eq(sensitivityProfiles.playerId, playerId))
      .orderBy(asc(sensitivityProfiles.id)),
  };
}

describe('ownBereavementEvent', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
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
    expectTypeOf<OwnBereavementEvent>().toExtend<JsonValue>();
    expectTypeOf(ownBereavementEvent.write).returns.resolves.toEqualTypeOf<OwnBereavementEvent>();
  });

  it('answers the player, the type, the request, the import, the day and both events with their texts and journal entries', async () => {
    const written = await ownBereavementEvent.write(db, A);

    expect(written).toStrictEqual({
      player: { id: A_UUID, name: 'Merrick Oldroyd 188785e9f1', status: 'paused' },
      eventType: { id: 'bereavement', name: 'Death of a loved one' },
      request: { id: AN_ID, reference: 'REQ-2026-0001' },
      imported: { id: AN_ID, sequenceNumber: 1 },
      day: '2026-11-20',
      events: [
        {
          id: AN_ID,
          referenceDateOn: '2024-11-20',
          description: 'A death close to the player was made public, instance 188785e9f1.',
          sourceTitle: 'A day of mourning, instance 188785e9f1',
          entryId: AN_ID,
        },
        {
          id: AN_ID,
          referenceDateOn: '2025-01-15',
          description: 'The player mourns someone close, as announced, instance 188785e9f1.',
          sourceTitle: 'News of a bereavement, instance 188785e9f1',
          entryId: AN_ID,
        },
      ],
    });
  });

  it('writes, for each event, its source, its outcome, its awaiting case and the entry that names it, with the import entry and the profile in three views', async () => {
    const written = await ownBereavementEvent.write(db, A);
    const [first, second] = written.events;
    const rows = await rowsOf(db, written);

    expect(rows).toMatchObject({
      player: [{ status: 'paused' }],
      requests: [{ id: written.request.id, status: 'imported' }],
      imports: [{ id: written.imported.id, backtestRequestId: written.request.id }],
      events: [
        {
          id: first.id,
          eventTypeId: 'bereavement',
          origin: 'historical',
          originImportId: written.imported.id,
          description: first.description,
        },
        { id: second.id, referenceDateOn: '2025-01-15', description: second.description },
      ],
      sources: [
        { playerEventId: first.id, title: first.sourceTitle },
        { playerEventId: second.id, title: second.sourceTitle },
      ],
      outcomes: [
        { outcome: 'added', playerEventId: first.id },
        { outcome: 'added', playerEventId: second.id },
      ],
      cases: [
        {
          eventTypeId: 'bereavement',
          origin: 'historical',
          status: 'awaiting_game',
          statusReason: 'mapping_not_established',
          referenceInstantOrigin: 'date_only',
          referenceInstantAt: new Date(Date.UTC(2024, 10, 21, 8)),
          measuredGameId: null,
        },
        { referenceInstantAt: new Date(Date.UTC(2025, 0, 16, 8)) },
      ],
      named: [
        { messageKey: 'historical_event_corrected', playerEventId: first.id },
        { messageKey: 'historical_event_corrected', playerEventId: second.id },
      ],
      playerEntries: [],
      importEntries: [{ messageKey: 'import_saved', playerEventId: null, playerId: null }],
      details: [
        { details: { operation: 'historical-event-correction' } },
        { details: { operation: 'historical-event-correction' } },
      ],
      profiles: [
        { eventTypeId: 'bereavement', view: 'all_cases' },
        { view: 'historical_only' },
        { view: 'tracked_only' },
      ],
    });
    expect(rows.events.map(({ caseId }) => caseId)).toStrictEqual(rows.cases.map(({ id }) => id));
  });

  it('says whether the instance of a key exists: after its write, and only for its key', async () => {
    await expect(ownBereavementEvent.exists(db, A)).resolves.toBe(false);

    await ownBereavementEvent.write(db, A);

    await expect(ownBereavementEvent.exists(db, A)).resolves.toBe(true);
    await expect(ownBereavementEvent.exists(db, B)).resolves.toBe(false);
  });

  it('gives each key its own rows over the one validated type, and leaves those of the first as they were', async () => {
    const mine = await ownBereavementEvent.write(db, A);
    const before = await rowsOf(db, mine);

    const theirs = await ownBereavementEvent.write(db, B);

    expect(theirs.player.id).not.toBe(mine.player.id);
    expect(theirs.imported.id).not.toBe(mine.imported.id);
    expect(theirs.events.map(({ id }) => id)).not.toContain(mine.events[0].id);
    expect(theirs.eventType).toStrictEqual(mine.eventType);
    await expect(rowsOf(db, mine)).resolves.toStrictEqual(before);
  });

  it('takes no place among the active players: their count stays as it was', async () => {
    await insertPlayer(db);
    const active = async () =>
      db
        .select({ id: followedPlayers.id })
        .from(followedPlayers)
        .where(eq(followedPlayers.status, 'active'));
    await expect(active()).resolves.toHaveLength(1);

    await ownBereavementEvent.write(db, A);
    await ownBereavementEvent.write(db, B);

    await expect(active()).resolves.toHaveLength(1);
    await expect(db.select().from(followedPlayers)).resolves.toHaveLength(3);
  });
});
