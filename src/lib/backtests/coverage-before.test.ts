import { beforeEach, describe, expect, it } from 'vitest';

import { backtestCoveragePeriods, createTestDatabase } from '@/lib/db';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertEventType,
  insertImport,
  insertPlayer,
  insertRequest,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { isTypeCoveredBefore } from './coverage-before';

import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 25, 0, 30));
const HOUR_MS = 3_600_000;
const PLAYER_ID = leaguePlayerId('p01');
const OTHER_PLAYER_ID = leaguePlayerId('p02');
const PAIR = { playerId: PLAYER_ID, eventTypeId: MEDIA_STORM };
const BIRTHDAY_PAIR = { playerId: PLAYER_ID, eventTypeId: BIRTHDAY };
const COVERED_YEAR = { startOn: '2025-11-01', endOn: '2026-10-31' } as const;

describe(
  'whether a research type was covered before an instant',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;

    /** Writes a coverage period of the media storm, recorded at `recordedAt` by a merge, `overrides` replacing any column. */
    async function addPeriod(
      recordedAt: number,
      overrides: Partial<typeof backtestCoveragePeriods.$inferInsert> = {},
    ): Promise<void> {
      await db.insert(backtestCoveragePeriods).values({
        playerId: PLAYER_ID,
        eventTypeId: MEDIA_STORM,
        ...COVERED_YEAR,
        sheetVersionNumber: 1,
        origin: 'merge',
        recordedAt: new Date(recordedAt),
        ...overrides,
      });
    }

    beforeEach(async () => {
      const database = await createTestDatabase();
      db = database.db;
      const restoreClock = installFakeClock(fixedClock(AT));
      await insertPlayer(db);
      await insertPlayer(db, { source: 'p02' });
      await insertEventType(db);
      await insertCalendarType(db);
      return async () => {
        restoreClock();
        await database.close();
      };
    }, DATABASE_TEST_TIMEOUT_MS);

    it('[CL-SUI-05] is false when no period was ever recorded', async () => {
      expect(await isTypeCoveredBefore(db, PAIR, AT)).toBe(false);
    });

    it('[CL-SUI-05] reads a period recorded a millisecond before the instant, not one recorded at it', async () => {
      await addPeriod(AT - 1);

      expect(await isTypeCoveredBefore(db, PAIR, AT)).toBe(true);
      expect(await isTypeCoveredBefore(db, PAIR, toEpochMs(AT - 1))).toBe(false);
      expect(await isTypeCoveredBefore(db, PAIR, toEpochMs(AT - HOUR_MS))).toBe(false);
    });

    it('[CL-SUI-05] ignores the periods of another player and of another type', async () => {
      await addPeriod(AT - HOUR_MS, { playerId: OTHER_PLAYER_ID });
      await addPeriod(AT - HOUR_MS, { eventTypeId: BIRTHDAY });

      expect(await isTypeCoveredBefore(db, PAIR, AT)).toBe(false);
      expect(
        await isTypeCoveredBefore(db, { playerId: OTHER_PLAYER_ID, eventTypeId: MEDIA_STORM }, AT),
      ).toBe(true);
      expect(await isTypeCoveredBefore(db, BIRTHDAY_PAIR, AT)).toBe(true);
    });

    it('[BKT-10] [CL-SUI-05] counts the period of an import that recorded no event', async () => {
      const request = await insertRequest(db, { playerId: PLAYER_ID });
      await insertImport(db, { request, importedAt: new Date(AT - HOUR_MS) });

      expect(await isTypeCoveredBefore(db, PAIR, AT)).toBe(true);
    });

    it('[BKT-10] [CL-SUI-05] counts a period under another sheet version than the request’s', async () => {
      await insertRequest(db, { playerId: PLAYER_ID });
      await addPeriod(AT - HOUR_MS, { sheetVersionNumber: 2 });

      expect(await isTypeCoveredBefore(db, PAIR, AT)).toBe(true);
    });

    it('[CL-SUI-05] counts a period that a merge or a split recorded, not only an import’s', async () => {
      await addPeriod(AT - HOUR_MS, { origin: 'merge' });
      await addPeriod(AT - HOUR_MS, { eventTypeId: BIRTHDAY, origin: 'split' });

      expect(await isTypeCoveredBefore(db, PAIR, AT)).toBe(true);
      expect(await isTypeCoveredBefore(db, BIRTHDAY_PAIR, AT)).toBe(true);
    });

    it('[CL-SUI-05] counts the period of a type withdrawn since', async () => {
      await insertEventType(db, {
        id: 'old-storm',
        name: 'Old storm',
        status: 'withdrawn',
        withdrawalReasonKind: 'entered',
        withdrawalReason: 'Too close to another type.',
      });
      await addPeriod(AT - HOUR_MS, { eventTypeId: 'old-storm' });

      expect(
        await isTypeCoveredBefore(db, { playerId: PLAYER_ID, eventTypeId: 'old-storm' }, AT),
      ).toBe(true);
    });
  },
);
