import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { alertSheetEvents, alertSheets, createTestDatabase } from '@/lib/db';
import { placeEvent } from '@/lib/stats-engine';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertDetectedEvent,
  insertEventType,
  insertExpectedGame,
  insertLeagueSeason,
  insertPlayer,
  insertSheetEvent,
  insertSheetSection,
  readInStorageOrder,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { gameAtDetection, groupingSheets } from './grouping-sheets';

import type { Database } from '@/lib/db';
import type { GroupingSheet } from '@/lib/stats-engine';

// Sunday 8 November 2026, noon in New York: team 1 plays next on the 10th, then the 13th.
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const MINUTE_MS = 60_000;
const SUPERSEDED = {
  state: 'superseded',
  supersededAt: new Date(NOW + MINUTE_MS),
  supersessionReason: 'postponed',
} as const;

/** The instant `minutes` after NOW. */
const at = (minutes: number) => toEpochMs(NOW + minutes * MINUTE_MS);

describe('gameAtDetection', () => {
  it('[CL-ALE-21] takes the game of the earliest entry, by recording instant then id, recorded no later than the production', () => {
    const entries = [
      { id: 7, gameId: 30, recordedAt: at(5) },
      { id: 9, gameId: 20, recordedAt: at(0) },
      { id: 8, gameId: 10, recordedAt: at(0) },
    ];
    expect(gameAtDetection(entries, at(0))).toBe(10);
  });

  it('[CL-ALE-21] gives none when the earliest entry is unknown, was recorded after the production, or is missing', () => {
    expect(gameAtDetection([{ id: 1, gameId: null, recordedAt: at(0) }], at(0))).toBeNull();
    expect(gameAtDetection([{ id: 1, gameId: 10, recordedAt: at(1) }], at(0))).toBeNull();
    expect(gameAtDetection([], at(0))).toBeNull();
  });
});

describe(
  'the sheets of a player as the grouping reads them',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;
    let playerId: string;
    let nov10: number;
    let nov13: number;

    beforeEach(async () => {
      const restoreClock = installFakeClock(fixedClock(NOW));
      const database = await createTestDatabase();
      db = database.db;
      await insertEventType(db);
      await insertLeagueSeason(db, '2026-27');
      ({ id: playerId } = await insertPlayer(db));
      ({ gameId: nov10 } = await teamOneGameOn(db, '2026-11-10'));
      ({ gameId: nov13 } = await teamOneGameOn(db, '2026-11-13'));
      return async () => {
        restoreClock();
        await database.close();
      };
    }, DATABASE_TEST_TIMEOUT_MS);

    /** A sheet produced now holding the events given, in its initial section; gives its number. */
    async function sheetWith(eventIds: readonly number[]): Promise<number> {
      const sheet = await insertAlertSheet(db, { playerId });
      const section = await insertSheetSection(db, { alertSheetId: sheet.id });
      for (const playerEventId of eventIds) {
        await insertSheetEvent(db, { sectionId: section.id, playerEventId });
      }
      return sheet.id;
    }

    const eventId = async () => {
      const event = await insertDetectedEvent(db, { playerId });
      return event.id;
    };
    const read = async () => db.transaction(async (tx) => groupingSheets(tx, playerId));

    it('[CL-ALE-21] [ALE-03] reads a sheet whose first entry is current: its game at detection and its current game are that game, with its events', async () => {
      const [first, second] = [await eventId(), await eventId()];
      const number = await sheetWith([first, second]);
      await insertExpectedGame(db, { alertSheetId: number, gameId: nov10 });
      expect(await read()).toStrictEqual([
        {
          number,
          playerId,
          expectedGameIdAtDetection: nov10,
          currentExpectedGameId: nov10,
          eventIds: [first, second],
        },
      ]);
    });

    it('[CL-ALE-21] [ALE-23] keeps the first game as the game at detection once a moved game supersedes it, so that an event of the first game still joins', async () => {
      const number = await sheetWith([await eventId()]);
      await insertExpectedGame(db, { alertSheetId: number, gameId: nov10, overrides: SUPERSEDED });
      await insertExpectedGame(db, {
        alertSheetId: number,
        gameId: nov13,
        overrides: { recordedAt: new Date(NOW + MINUTE_MS) },
      });
      const sheets = await read();
      expect(
        sheets.map((sheet) => [sheet.expectedGameIdAtDetection, sheet.currentExpectedGameId]),
      ).toStrictEqual([[nov10, nov13]]);
      const arriving = await eventId();
      const placement = placeEvent(
        { origin: 'detected', eventId: arriving, playerId, expectedGameIdAtDetection: nov10 },
        sheets,
      );
      expect(placement).toStrictEqual({ kind: 'joins', sheet: sheets[0] });
    });

    it('[CL-ALE-21] [CL-ALE-18] gives a sheet whose first entry is unknown no game at detection and no current game', async () => {
      const number = await sheetWith([await eventId()]);
      await insertExpectedGame(db, { alertSheetId: number, gameId: null });
      const [sheet] = await read();
      expect([sheet?.expectedGameIdAtDetection, sheet?.currentExpectedGameId]).toStrictEqual([
        null,
        null,
      ]);
    });

    it('[CL-ALE-21] [H-ALE-02] gives no game at detection to sheets whose only entry was recorded after their production, so that an arriving event of their game gets a new sheet related to both', async () => {
      const later = { recordedAt: new Date(NOW + MINUTE_MS) };
      const one = await sheetWith([await eventId()]);
      const other = await sheetWith([await eventId()]);
      await insertExpectedGame(db, { alertSheetId: one, gameId: nov10, overrides: later });
      await insertExpectedGame(db, { alertSheetId: other, gameId: nov10, overrides: later });
      const sheets: readonly GroupingSheet[] = await read();
      expect(sheets.map((sheet) => [sheet.number, sheet.expectedGameIdAtDetection])).toStrictEqual([
        [one, null],
        [other, null],
      ]);
      const arriving = await eventId();
      const placement = placeEvent(
        { origin: 'detected', eventId: arriving, playerId, expectedGameIdAtDetection: nov10 },
        sheets,
      );
      expect(placement).toStrictEqual({ kind: 'new_sheet', relatedSheets: sheets });
    });

    it('[ALE-03] [ALE-20] gives each of two sheets its own game and events, by sheet number, its events in the order they were placed', async () => {
      const [one, two, three] = [await eventId(), await eventId(), await eventId()];
      const first = await sheetWith([one, two]);
      const second = await sheetWith([three]);
      await insertExpectedGame(db, { alertSheetId: first, gameId: nov10 });
      await insertExpectedGame(db, { alertSheetId: second, gameId: nov13 });
      // A row written again is stored last, so that only the order asked for gives it first.
      await db.update(alertSheets).set({ isLate: true }).where(eq(alertSheets.id, first));
      await db
        .update(alertSheetEvents)
        .set({ detectionConfidenceAtIssue: 80 })
        .where(eq(alertSheetEvents.playerEventId, one));
      const sheets = await readInStorageOrder(db, async (tx) => groupingSheets(tx, playerId));
      expect(
        sheets.map((sheet) => [
          sheet.number,
          sheet.expectedGameIdAtDetection,
          sheet.currentExpectedGameId,
          sheet.eventIds,
        ]),
      ).toStrictEqual([
        [first, nov10, nov10, [one, two]],
        [second, nov13, nov13, [three]],
      ]);
    });

    it('[ALE-03] reads the sheets of this player alone', async () => {
      const otherPlayer = await insertPlayer(db, { source: 'p02' });
      await insertAlertSheet(db, { playerId: otherPlayer.id });
      const number = await sheetWith([]);
      const sheets = await read();
      expect(sheets.map((sheet) => sheet.number)).toStrictEqual([number]);
    });
  },
);
