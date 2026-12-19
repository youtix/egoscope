import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, nextValue } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAwaitingCase,
  insertDetectedEvent,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertPressSource,
  insertRequest,
  leaguePlayerId,
} from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import { nameKey, referenceNames } from './names';
import { list } from './read';
import { record } from './record';

import type { JournalObjectRef } from './references';
import type { Database } from '@/lib/db';

const PARIS = 'Europe/Paris';
const PLAYER_ID = leaguePlayerId('p01');
// 17 November 2026 at 23:30 UTC, already the 18th in Paris: a detected event's day.
const LATE_ON_THE_17TH = toEpochMs(Date.UTC(2026, 10, 17, 23, 30));
const at = (minute: number) => toEpochMs(Date.UTC(2026, 10, 20, 9, minute));

/** A database of its own, closed when the test ends, with the first invented player and the media storm. */
async function databaseWithPlayer(): Promise<Database> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  await insertPlayer(database.db);
  await insertEventType(database.db);
  return database.db;
}

describe(
  'the names of the items that the journal names',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    it('[TRV-41] [CL-TRV-10] [IHM-38] names each live item at display: a player, a type, an event by its type, player and date, a case, a request, and an import by its number, leading to its request', async () => {
      const db = await databaseWithPlayer();
      // An earlier request, of another player, and two numbers of the import sequence already
      // taken, so that the import's identifier (1), its number (3) and its request's
      // identifier (2) all differ.
      await insertPlayer(db, { source: 'p02' });
      await insertRequest(db, { playerId: leaguePlayerId('p02') });
      const request = await insertRequest(db, { playerId: PLAYER_ID });
      await db.transaction(async (tx) => {
        await nextValue(tx, 'import_sequence');
        await nextValue(tx, 'import_sequence');
      });
      const imported = await insertImport(db, { request });
      const historical = await insertHistoricalEvent(db, {
        playerId: PLAYER_ID,
        originImportId: imported.id,
      });
      const detected = await insertDetectedEvent(db, {
        playerId: PLAYER_ID,
        overrides: { referenceAt: new Date(LATE_ON_THE_17TH) },
      });
      const undated = await insertDetectedEvent(db, {
        playerId: PLAYER_ID,
        overrides: { referenceDatePrecision: 'none' },
      });
      const awaiting = await insertAwaitingCase(db, { playerId: PLAYER_ID });
      await db.transaction(async (tx) => {
        await record(tx, { messageKey: 'player_paused', playerId: PLAYER_ID, occurredAt: at(1) });
        await record(tx, {
          messageKey: 'type_proposal_saved',
          eventTypeId: 'media-storm',
          occurredAt: at(2),
        });
        await record(tx, {
          messageKey: 'event_requalified',
          playerEventId: historical.id,
          occurredAt: at(3),
        });
        await record(tx, {
          messageKey: 'event_requalified',
          playerEventId: detected.id,
          occurredAt: at(4),
        });
        await record(tx, {
          messageKey: 'event_requalified',
          playerEventId: undated.id,
          occurredAt: at(5),
        });
        await record(tx, { messageKey: 'case_excluded', caseId: awaiting.id, occurredAt: at(6) });
        await record(tx, {
          messageKey: 'backtest_request_created',
          backtestRequestId: request.id,
          occurredAt: at(7),
        });
        await record(tx, { messageKey: 'import_saved', importId: imported.id, occurredAt: at(8) });
      });

      const page = await list(db, { timeZone: PARIS, pageSize: 20 });
      const shown = page.entries.map((entry) => entry.text).toReversed();

      expect([imported.id, imported.sequenceNumber, request.id]).toStrictEqual([1, 3, 2]);
      expect(page.entries.map((entry) => entry.importRequestId)).toStrictEqual([
        2,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
      ]);
      expect(shown.map((text) => text.slice(0, text.indexOf('.') + 1))).toStrictEqual([
        'You paused Ansel Varga.',
        'You saved the type Media storm as a proposal.',
        'You moved the Media storm event of Ansel Varga on Wed 20 Nov 2024 to another type.',
        'You moved the Media storm event of Ansel Varga on Wed 18 Nov 2026 to another type.',
        'You moved the undated Media storm event of Ansel Varga to another type.',
        'You excluded the case of Ansel Varga for Media storm from the calculations.',
        `You created the backtest request ${request.reference}.`,
        `You saved import 3 of the backtest request ${request.reference}.`,
      ]);
    });

    it('[CL-TRV-10] keeps the words of what an item is for a kind it does not name, and for an item that no lookup finds', async () => {
      const db = await databaseWithPlayer();
      const gone: JournalObjectRef = { kind: 'case', id: 404 };
      const incident: JournalObjectRef = { kind: 'incident', id: 7 };

      const names = await referenceNames(
        db,
        [gone, incident, { kind: 'player', id: PLAYER_ID }, null],
        PARIS,
      );

      expect([...names]).toStrictEqual([
        [nameKey({ kind: 'player', id: PLAYER_ID }), { name: 'Ansel Varga' }],
      ]);
    });

    it('[CL-TRV-10] writes a live item that no lookup names by what it is: a press source', async () => {
      const db = await databaseWithPlayer();
      const source = await insertPressSource(db);
      await db.transaction(async (tx) => {
        await record(tx, { messageKey: 'press_source_added', pressSourceId: source.id });
      });

      const page = await list(db, { timeZone: PARIS, pageSize: 1, withTechnicalDetails: false });

      expect(page.entries.map((entry) => entry.text)).toStrictEqual([
        'You added a press source. It is read at the next collection. What to do: nothing.',
      ]);
    });

    it('[TRV-41] reads the names of a page in one statement per kind of item named, whatever the number of entries', async () => {
      const db = await databaseWithPlayer();
      await insertPlayer(db, { source: 'p02' });
      const select = vi.spyOn(db, 'select');
      const refs: readonly JournalObjectRef[] = [
        { kind: 'player', id: PLAYER_ID },
        { kind: 'player', id: leaguePlayerId('p02') },
        { kind: 'player', id: PLAYER_ID },
        { kind: 'eventType', id: 'media-storm' },
        { kind: 'eventType', id: 'media-storm' },
        { kind: 'alertSheet', id: 3 },
      ];

      const names = await referenceNames(db, refs, PARIS);

      expect(select).toHaveBeenCalledTimes(2);
      expect(names.size).toBe(3);
      await expect(referenceNames(db, [], PARIS)).resolves.toStrictEqual(new Map());
      expect(select).toHaveBeenCalledTimes(2);
    });
  },
);
