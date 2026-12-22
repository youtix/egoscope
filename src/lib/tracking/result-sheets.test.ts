import { asc, eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished } from 'vitest';

import { alertSheets, boxScores, createTestDatabase, games } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertAwaitingCase,
  insertBoxScores,
  insertDetectedEvent,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  insertSheetEvent,
  insertSheetSection,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { closeSheetsOfCase } from './result-sheets';
import { required } from './stored-values';

import type { Database } from '@/lib/db';

// 1 July 2025 at noon UTC, after the season of the cases: the clock of the tests.
const T = toEpochMs(Date.UTC(2025, 6, 1, 12));
const SEASON = '2024-25';
// The type of the later section of a sheet, another than that of its initial section.
const LATER_TYPE = 'press-conference';
// A case measured with a final gap of 0.5.
const MEASURED = {
  status: 'measured',
  statusReason: null,
  measuredMinutes: 31.5,
  performanceIndex: 14,
  baselineSeason: SEASON,
  baselinePhase: 'regular_season',
  baselineGameCount: 9,
  baselineMean: 12.4,
  baselineStandardDeviation: 3.1,
  baselineStatus: 'final',
  baselineIsPartial: false,
  normalizedGap: 0.5,
  gapStatus: 'final',
} as const;
const DISMISSED = {
  detectedStatus: 'dismissed',
  dismissalReason: 'not_an_event',
  dismissedAt: new Date(T),
} as const;

/**
 * A sheet of the player holding the events given in its initial section, followed by the
 * section of a later event of another type when `later` is set.
 */
async function sheetWith(
  db: Database,
  {
    playerId,
    eventIds,
    later = false,
  }: Readonly<{ playerId: string; eventIds: readonly number[]; later?: boolean }>,
) {
  const sheet = await insertAlertSheet(db, { playerId, overrides: { producedAt: new Date(T) } });
  const section = await insertSheetSection(db, { alertSheetId: sheet.id });
  for (const playerEventId of eventIds) {
    await insertSheetEvent(db, { sectionId: section.id, playerEventId });
  }
  if (later) {
    const overrides = { kind: 'later_event', eventTypeId: LATER_TYPE } as const;
    await insertSheetSection(db, { alertSheetId: sheet.id, overrides });
  }
  return sheet.id;
}

describe(
  'the sheets of a case that left awaiting its game',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    it('[ALE-26] [CL-SUI-22] closes the sheets of every event of the case, a dismissed one included, and no other sheet', async () => {
      onTestFinished(installFakeClock(fixedClock(T)));
      const created = await createTestDatabase();
      onTestFinished(created.close);
      const { db } = created;
      await insertEventType(db);
      await insertEventType(db, { id: LATER_TYPE, name: LATER_TYPE });
      await insertLeagueSeason(db, SEASON);
      const { id: playerId } = await insertPlayer(db, { source: 'p01' });
      await insertBoxScores(db, { playerId, source: 'p01', season: SEASON });
      const played = await db
        .select({ id: games.id })
        .from(boxScores)
        .innerJoin(games, eq(games.id, boxScores.gameId))
        .where(eq(boxScores.playerId, playerId))
        .orderBy(asc(games.scheduledStartAt));
      // A case of the player measured at his game of rank `rank`.
      const measuredCase = async (rank: number) => {
        const overrides = { ...MEASURED, measuredGameId: required(played[rank]).id };
        const { id } = await insertAwaitingCase(db, { playerId, overrides });
        return id;
      };
      // Another measured case of the player, whose sheet the closure leaves open.
      const other = await measuredCase(0);
      const caseId = await measuredCase(1);
      const live = await insertDetectedEvent(db, { playerId, overrides: { caseId } });
      const dismissed = await insertDetectedEvent(db, {
        playerId,
        overrides: { caseId, ...DISMISSED },
      });
      const ofOther = await insertDetectedEvent(db, { playerId, overrides: { caseId: other } });
      const alsoOfOther = await insertDetectedEvent(db, { playerId, overrides: { caseId: other } });
      // The other case's sheet has a later section, so that no section written after it has
      // the identifier of its own sheet: a section's sheet is never read as the section.
      const otherSheet = await sheetWith(db, { playerId, eventIds: [ofOther.id], later: true });
      const liveSheet = await sheetWith(db, { playerId, eventIds: [live.id] });
      // A sheet that the case's dismissed event shares with the other case, measured too.
      const sharedSheet = await sheetWith(db, {
        playerId,
        eventIds: [dismissed.id, alsoOfOther.id],
      });

      await db.transaction(async (tx) => closeSheetsOfCase(tx, caseId));

      const statuses = await db
        .select({ id: alertSheets.id, status: alertSheets.status })
        .from(alertSheets)
        .orderBy(asc(alertSheets.id));
      expect(statuses).toStrictEqual([
        { id: otherSheet, status: 'open' },
        { id: liveSheet, status: 'closed' },
        { id: sharedSheet, status: 'closed' },
      ]);
    });
  },
);
