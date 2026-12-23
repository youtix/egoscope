import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, eventSources, parameterOverrides } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarCase,
  insertCalendarType,
  insertDetectedEvent,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import { currentVersion, readEventEdit } from './historical-edit-queries';

import type { Database } from '@/lib/db';
import type { EventFactoryOptions } from '@/lib/testing';

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));

const CREATED_AT = toEpochMs(Date.UTC(2026, 10, 2, 8));
// 20 November 2024 at 21:30 in Paris, 20:30 UTC, written with Paris's offset then.
const PARIS_EVENING = toEpochMs(Date.UTC(2024, 10, 20, 20, 30));
const PARIS_OFFSET = 60;
const NEW_YORK_OFFSET = -300;
const INDIA_OFFSET = 330;
// The zones of the database at +05:30 in November 2024, under the names a runtime lists.
const IN_AN_INDIA_ZONE: unknown = expect.stringMatching(/^Asia\/(?:Calcutta|Colombo|Kolkata)$/u);
// The second 01:30 of 3 November 2024 in New York, at -05:00 once the clocks fell back.
const FALL_BACK_SECOND = toEpochMs(Date.UTC(2024, 10, 3, 6, 30));
// 20 November 2024 at 14:05:30 UTC, written with its seconds, which no form field holds.
const WITH_SECONDS = toEpochMs(Date.UTC(2024, 10, 20, 14, 5, 30));
// 21 November 2024 at 20:00:15 UTC, written 01:30:15 the next day at +05:30.
const INDIA_WITH_SECONDS = toEpochMs(Date.UTC(2024, 10, 21, 20, 0, 15));
// 20 November 1965 at 14:05:30 UTC, an instant before 1970 written with its seconds.
const BEFORE_1970_WITH_SECONDS = toEpochMs(Date.UTC(1965, 10, 20, 14, 5, 30));
// An offset that no zone of the database has: past +14:00.
const BEYOND_ANY_ZONE = 900;
const STORED_LINK = 'https://news.example.com/2024/11/20/storm';
const SECOND_LINK = 'https://daily.example.org/storm';

/** A database of the test's own, which the server reads, with the validated media storm. */
async function servedDatabase(): Promise<Database> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  getDb.mockResolvedValue({ ok: true, db: database.db });
  await insertEventType(database.db);
  return database.db;
}

/** A historical media storm of a followed player, with `overrides` on its row. */
async function historical(db: Database, overrides: EventFactoryOptions['overrides'] = {}) {
  const { id: playerId } = await insertPlayer(db);
  const imported = await insertImport(db, { request: await insertRequest(db, { playerId }) });
  return insertHistoricalEvent(db, { playerId, originImportId: imported.id, overrides });
}

/** A historical event of an owner in New York, written there on 20 November 2024 at 15:30. */
async function writtenInNewYork(db: Database) {
  await db
    .insert(parameterOverrides)
    .values({ parameterKey: 'display.timeZone', value: 'America/New_York' });
  return historical(db, {
    referenceAt: new Date(PARIS_EVENING),
    referenceOffsetMinutes: NEW_YORK_OFFSET,
    referenceDatePrecision: 'exact',
  });
}

/**
 * The form's public date of a historical event whose reference instant `at` was written
 * with `offsetMinutes`, for an owner in `ownerZone`, Paris unless named.
 */
async function publicDateOf(offsetMinutes: number, at = PARIS_EVENING, ownerZone = 'Europe/Paris') {
  const db = await servedDatabase();
  await db
    .insert(parameterOverrides)
    .values({ parameterKey: 'display.timeZone', value: ownerZone });
  const event = await historical(db, {
    referenceAt: new Date(at),
    referenceOffsetMinutes: offsetMinutes,
    referenceDatePrecision: 'exact',
  });
  const read = await readEventEdit(event.id);
  return read?.edit.origin === 'historical' ? read.edit.publicDate : undefined;
}

describe('readEventEdit', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[IMP-32] [CL-IMP-29] gives a historical event every corrected field, the validated research types to choose from, and the owner’s zone', async () => {
    const db = await servedDatabase();
    await insertCalendarType(db);
    await insertEventType(db, { id: 'trade-rumor', name: 'Trade rumor', status: 'proposed' });
    const event = await historical(db, { unverifiedNote: 'The exact day is not confirmed.' });
    await db.insert(eventSources).values([
      {
        playerEventId: event.id,
        position: 1,
        url: STORED_LINK,
        cleanedUrl: STORED_LINK,
        outlet: 'News',
        title: 'Storm',
        publicationDateOn: '2024-11-20',
        addedAt: new Date(CREATED_AT),
      },
      {
        playerEventId: event.id,
        position: 2,
        url: SECOND_LINK,
        cleanedUrl: SECOND_LINK,
        publicationDateOn: '2024-11-20',
        publicationAt: new Date(PARIS_EVENING),
        publicationOffsetMinutes: PARIS_OFFSET,
        addedAt: new Date(CREATED_AT),
      },
    ]);

    await expect(readEventEdit(event.id)).resolves.toStrictEqual({
      zone: 'Europe/Paris',
      edit: {
        origin: 'historical',
        version: event.rowVersion,
        types: [{ value: 'media-storm', label: 'Media storm' }],
        typeId: 'media-storm',
        publicDate: { on: '2024-11-20', time: '', zone: '' },
        description: event.description,
        sources: [
          {
            url: STORED_LINK,
            outlet: 'News',
            title: 'Storm',
            published: { on: '2024-11-20', time: '', zone: '' },
          },
          {
            url: SECOND_LINK,
            outlet: '',
            title: '',
            published: { on: '2024-11-20', time: '21:30', zone: '' },
          },
        ],
        context: { injuryReturn: 'unknown', gameStakes: 'unknown' },
        researchConfidence: 'high',
        unverifiedNote: 'The exact day is not confirmed.',
        zoneName: 'Paris time',
      },
    });
  });

  it('[IMP-32] [CL-IMP-37] keeps first among the choices the event’s own type once it is no longer validated', async () => {
    const db = await servedDatabase();
    await insertEventType(db, {
      id: 'trade-rumor',
      name: 'Trade rumor',
      status: 'withdrawn',
      withdrawalReasonKind: 'entered',
      withdrawalReason: 'No longer looked for.',
    });
    const event = await historical(db, {
      eventTypeId: 'trade-rumor',
      sheetEventTypeId: 'trade-rumor',
    });

    const read = await readEventEdit(event.id);

    expect(read?.edit).toMatchObject({
      typeId: 'trade-rumor',
      types: [
        { value: 'trade-rumor', label: 'Trade rumor' },
        { value: 'media-storm', label: 'Media storm' },
      ],
      unverifiedNote: '',
    });
  });

  it.each([
    [
      'the owner’s zone gave it its offset',
      PARIS_OFFSET,
      { on: '2024-11-20', time: '21:30', zone: '' },
    ],
    [
      'another whole-hour offset, in its zone',
      NEW_YORK_OFFSET,
      { on: '2024-11-20', time: '15:30', zone: 'Etc/GMT+5' },
    ],
    [
      'an offset of no zone all year, in a zone that has it then',
      INDIA_OFFSET,
      { on: '2024-11-21', time: '02:00', zone: IN_AN_INDIA_ZONE },
    ],
    [
      'an offset beyond every zone, in the owner’s zone',
      BEYOND_ANY_ZONE,
      { on: '2024-11-20', time: '21:30', zone: '' },
    ],
  ])(
    '[CL-IMP-31] [CL-IMP-09] shows a timed public date at the time it was written: %s',
    async (_case, offsetMinutes, shown) => {
      await expect(publicDateOf(offsetMinutes)).resolves.toStrictEqual(shown);
    },
  );

  it.each([
    [
      'the second 01:30 of a fall-back in that zone, in the zone of its offset',
      { at: FALL_BACK_SECOND, offsetMinutes: NEW_YORK_OFFSET },
      { on: '2024-11-03', time: '01:30', zone: 'Etc/GMT+5' },
    ],
    [
      'a time written with seconds at the owner’s offset, at its minute, with no zone',
      { at: WITH_SECONDS, offsetMinutes: NEW_YORK_OFFSET },
      { on: '2024-11-20', time: '09:05', zone: '' },
    ],
    [
      'a time written with seconds, at its minute, in the zone of its offset',
      { at: WITH_SECONDS, offsetMinutes: 0 },
      { on: '2024-11-20', time: '14:05', zone: 'UTC' },
    ],
    [
      'a time written with seconds at +05:30, at its day and minute, in a zone that has it then',
      { at: INDIA_WITH_SECONDS, offsetMinutes: INDIA_OFFSET },
      { on: '2024-11-22', time: '01:30', zone: IN_AN_INDIA_ZONE },
    ],
    [
      'a time before 1970 written with seconds, at the minute that holds it',
      { at: BEFORE_1970_WITH_SECONDS, offsetMinutes: 0 },
      { on: '1965-11-20', time: '14:05', zone: 'UTC' },
    ],
  ])(
    '[IMP-32] [CL-IMP-31] shows an owner in New York only a zone that gives back the stored instant, to the minute: %s',
    async (_case, { at, offsetMinutes }, shown) => {
      await expect(publicDateOf(offsetMinutes, at, 'America/New_York')).resolves.toStrictEqual(
        shown,
      );
    },
  );

  it('[IMP-32] gives the UTC zone the time written at offset zero', async () => {
    await expect(publicDateOf(0)).resolves.toStrictEqual({
      on: '2024-11-20',
      time: '20:30',
      zone: 'UTC',
    });
  });

  it('[CL-IHM-21] gives a calendar-derived event its two context indications alone', async () => {
    const db = await servedDatabase();
    const { id: playerId } = await insertPlayer(db);
    const season = await insertLeagueSeason(db, '2026-27');
    const [derivedGameId = 0] = season.values();
    const { event } = await insertCalendarCase(db, {
      playerId,
      derivedGameId,
      createdAt: CREATED_AT,
    });

    await expect(readEventEdit(event.id)).resolves.toStrictEqual({
      zone: 'Europe/Paris',
      edit: {
        origin: 'calendar',
        version: event.rowVersion,
        context: { injuryReturn: 'unknown', gameStakes: 'unknown' },
      },
    });
  });

  it('[CL-IHM-21] gives a detected event nothing to correct here', async () => {
    const db = await servedDatabase();
    const { id: playerId } = await insertPlayer(db);
    const event = await insertDetectedEvent(db, { playerId });

    await expect(readEventEdit(event.id)).resolves.toStrictEqual({
      zone: 'Europe/Paris',
      edit: { origin: 'detected' },
    });
  });

  it('[CL-IHM-19] [CL-IHM-04] finds no event of an unknown identifier, and reads the owner’s own zone', async () => {
    const db = await servedDatabase();
    await db
      .insert(parameterOverrides)
      .values({ parameterKey: 'display.timeZone', value: 'America/New_York' });
    const event = await historical(db);

    await expect(readEventEdit(event.id + 1)).resolves.toBeNull();
    await expect(readEventEdit(event.id)).resolves.toMatchObject({
      zone: 'America/New_York',
      edit: { zoneName: 'New York time' },
    });
  });

  it('[CL-IMP-31] [CL-IHM-04] shows a timed date in the owner’s own zone when that zone gave it its offset', async () => {
    const db = await servedDatabase();
    const event = await writtenInNewYork(db);

    const read = await readEventEdit(event.id);

    expect(read?.edit.origin === 'historical' && read.edit.publicDate).toStrictEqual({
      on: '2024-11-20',
      time: '15:30',
      zone: '',
    });
  });

  it('fails, for the error screen to show, on a server without a database', async () => {
    getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(readEventEdit(1)).rejects.toThrow(
      'The server cannot read the event: database-not-configured.',
    );
  });
});

describe('currentVersion', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[CL-IHM-18] writes every corrected field of a historical event, with its version', async () => {
    const db = await servedDatabase();
    const event = await historical(db, {
      referenceAt: new Date(PARIS_EVENING),
      referenceOffsetMinutes: PARIS_OFFSET,
      referenceDatePrecision: 'exact',
      researchConfidence: 'medium',
    });
    await db.insert(eventSources).values([
      {
        playerEventId: event.id,
        position: 1,
        url: STORED_LINK,
        cleanedUrl: STORED_LINK,
        outlet: 'News',
        title: 'Storm',
        publicationDateOn: '2024-11-20',
        addedAt: new Date(CREATED_AT),
      },
      {
        playerEventId: event.id,
        position: 2,
        url: SECOND_LINK,
        cleanedUrl: SECOND_LINK,
        publicationDateOn: '2024-11-20',
        publicationAt: new Date(PARIS_EVENING),
        publicationOffsetMinutes: PARIS_OFFSET,
        addedAt: new Date(CREATED_AT),
      },
    ]);

    await expect(currentVersion(db, event.id)).resolves.toStrictEqual({
      version: event.rowVersion,
      facts: [
        ['Type', 'Media storm'],
        ['Public date', 'Wednesday 20 November 2024, 21:30 Paris time'],
        ['Description', event.description],
        ['Source 1', `${STORED_LINK} — News — Storm — Wednesday 20 November 2024`],
        ['Source 2', `${SECOND_LINK} — Wednesday 20 November 2024, 21:30 Paris time`],
        ['Return from injury', 'Unknown'],
        ['Game stakes', 'Unknown'],
        ['Research confidence', 'Medium'],
        ['Unverified note', 'None'],
      ],
    });
  });

  it('[CL-IHM-18] [CL-IHM-04] writes a timed date in the owner’s own zone', async () => {
    const db = await servedDatabase();
    const event = await writtenInNewYork(db);

    const current = await currentVersion(db, event.id);

    expect(current?.facts[1]).toStrictEqual([
      'Public date',
      'Wednesday 20 November 2024, 15:30 New York time',
    ]);
  });

  it('[CL-IHM-18] writes the unverified note of a historical event when it has one', async () => {
    const db = await servedDatabase();
    const event = await historical(db, { unverifiedNote: 'The exact day is not confirmed.' });

    const current = await currentVersion(db, event.id);

    expect(current?.facts.at(-1)).toStrictEqual([
      'Unverified note',
      'The exact day is not confirmed.',
    ]);
  });

  it('[CL-IHM-18] [CL-IHM-21] writes the context alone of a calendar-derived event', async () => {
    const db = await servedDatabase();
    const { id: playerId } = await insertPlayer(db);
    const season = await insertLeagueSeason(db, '2026-27');
    const [derivedGameId = 0] = season.values();
    const { event } = await insertCalendarCase(db, {
      playerId,
      derivedGameId,
      createdAt: CREATED_AT,
    });

    await expect(currentVersion(db, event.id)).resolves.toStrictEqual({
      version: event.rowVersion,
      facts: [
        ['Return from injury', 'Unknown'],
        ['Game stakes', 'Unknown'],
      ],
    });
  });

  it('[CL-IHM-19] finds nothing once the event is gone', async () => {
    const db = await servedDatabase();
    await expect(currentVersion(db, 1)).resolves.toBeNull();
  });
});
