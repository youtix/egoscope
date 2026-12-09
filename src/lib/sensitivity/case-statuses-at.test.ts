import { beforeEach, describe, expect, it } from 'vitest';

import { caseHistoryEntries, cases, createTestDatabase } from '@/lib/db';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertEventType,
  insertPlayer,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { historicalCaseStatusesAt } from './case-statuses-at';

import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

const AT = toEpochMs(Date.UTC(2026, 10, 25, 0, 30));
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const PLAYER_ID = leaguePlayerId('p01');
const OTHER_PLAYER_ID = leaguePlayerId('p02');
const PAIR = { playerId: PLAYER_ID, eventTypeId: MEDIA_STORM };

// The outcomes that the entries record.
const NOT_PLAYED = { status: 'awaiting_game', statusReason: 'game_not_played_yet' } as const;
const PENDING = { status: 'awaiting_game', statusReason: 'statistics_pending' } as const;
const INCOMPLETE = { status: 'not_measurable', statusReason: 'box_score_incomplete' } as const;
const UNCOVERED = { status: 'not_measurable', statusReason: 'season_not_covered' } as const;
const MEASURED = { status: 'measured', statusReason: null } as const;

/** The columns of a stored historical case of the pair that is awaiting its game now, created well before `AT`. */
const STORED_CASE = {
  playerId: PLAYER_ID,
  eventTypeId: MEDIA_STORM,
  origin: 'historical',
  createdAt: new Date(AT - DAY_MS),
  status: 'awaiting_game',
  statusReason: 'game_not_played_yet',
  referenceInstantOrigin: 'known_in_advance',
} as const satisfies typeof cases.$inferInsert;

describe(
  'the status of a pair’s historical cases at an instant',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;

    /** Writes a case of the stored shape above, `overrides` replacing any column, and gives its id. */
    async function addCase(overrides: Partial<typeof cases.$inferInsert> = {}): Promise<number> {
      const [row] = await db
        .insert(cases)
        .values({ ...STORED_CASE, ...overrides })
        .returning({ id: cases.id });
      return row?.id ?? 0;
    }

    /** Writes a history entry of the case, recorded at `recordedAt`. */
    async function addEntry(
      caseId: number,
      recordedAt: EpochMs,
      outcome: Pick<typeof caseHistoryEntries.$inferInsert, 'status' | 'statusReason'>,
    ): Promise<void> {
      await db
        .insert(caseHistoryEntries)
        .values({ caseId, recordedAt: new Date(recordedAt), ...outcome, cause: 'new_cases' });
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

    it('[CL-SUI-05] reads an entry recorded one millisecond before the instant, not one recorded at it', async () => {
      const before = await addCase();
      await addEntry(before, toEpochMs(AT - HOUR_MS), NOT_PLAYED);
      await addEntry(before, toEpochMs(AT - 1), PENDING);
      const at = await addCase();
      await addEntry(at, toEpochMs(AT - HOUR_MS), NOT_PLAYED);
      await addEntry(at, AT, MEASURED);
      const onlyAt = await addCase();
      await addEntry(onlyAt, AT, MEASURED);

      expect(await historicalCaseStatusesAt(db, PAIR, AT)).toStrictEqual([
        { caseId: before, status: 'awaiting_game', statusReason: 'statistics_pending' },
        { caseId: at, status: 'awaiting_game', statusReason: 'game_not_played_yet' },
        { caseId: onlyAt, status: null, statusReason: null },
      ]);
    });

    it('[CL-SUI-05] leaves out a case created at the instant and keeps one created a millisecond before, with no status', async () => {
      const kept = await addCase({ createdAt: new Date(AT - 1) });
      await addCase({ createdAt: new Date(AT) });
      await addCase({ createdAt: new Date(AT + HOUR_MS) });

      expect(await historicalCaseStatusesAt(db, PAIR, AT)).toStrictEqual([
        { caseId: kept, status: null, statusReason: null },
      ]);
    });

    it('[CL-SUI-05] gives no status to a case with no entry before the instant, whatever its current row says', async () => {
      const noEntry = await addCase({
        status: 'not_measurable',
        statusReason: 'season_not_covered',
      });
      const late = await addCase({ status: 'not_measurable', statusReason: 'season_not_covered' });
      await addEntry(late, toEpochMs(AT + HOUR_MS), UNCOVERED);

      expect(await historicalCaseStatusesAt(db, PAIR, AT)).toStrictEqual([
        { caseId: noEntry, status: null, statusReason: null },
        { caseId: late, status: null, statusReason: null },
      ]);
    });

    it('[CL-SUI-05] reads, of two entries recorded at one instant, the one written last', async () => {
      const forward = await addCase();
      await addEntry(forward, toEpochMs(AT - HOUR_MS), PENDING);
      await addEntry(forward, toEpochMs(AT - HOUR_MS), INCOMPLETE);
      const backward = await addCase();
      await addEntry(backward, toEpochMs(AT - HOUR_MS), INCOMPLETE);
      await addEntry(backward, toEpochMs(AT - HOUR_MS), PENDING);

      expect(await historicalCaseStatusesAt(db, PAIR, AT)).toStrictEqual([
        { caseId: forward, status: 'not_measurable', statusReason: 'box_score_incomplete' },
        { caseId: backward, status: 'awaiting_game', statusReason: 'statistics_pending' },
      ]);
    });

    it('[CL-SUI-05] reads the entry recorded last, not the one written last, when the later write carries the earlier instant', async () => {
      const caseId = await addCase();
      await addEntry(caseId, toEpochMs(AT - HOUR_MS), PENDING);
      await addEntry(caseId, toEpochMs(AT - 2 * HOUR_MS), INCOMPLETE);

      expect(await historicalCaseStatusesAt(db, PAIR, AT)).toStrictEqual([
        { caseId, status: 'awaiting_game', statusReason: 'statistics_pending' },
      ]);
    });

    it('[CL-SUI-05] reads the status of the instant, not the current one, nor the latest entry whatever its instant', async () => {
      const caseId = await addCase({
        status: 'not_measurable',
        statusReason: 'season_not_covered',
      });
      await addEntry(caseId, toEpochMs(AT - 3 * HOUR_MS), NOT_PLAYED);
      await addEntry(caseId, toEpochMs(AT - 2 * HOUR_MS), PENDING);
      await addEntry(caseId, toEpochMs(AT + HOUR_MS), MEASURED);

      expect(await historicalCaseStatusesAt(db, PAIR, AT)).toStrictEqual([
        { caseId, status: 'awaiting_game', statusReason: 'statistics_pending' },
      ]);
      expect(await historicalCaseStatusesAt(db, PAIR, toEpochMs(AT + 2 * HOUR_MS))).toStrictEqual([
        { caseId, status: 'measured', statusReason: null },
      ]);
    });

    it('[CL-SUI-05] leaves out a tracked case, a case of another type and a case of another player', async () => {
      const wanted = await addCase();
      await addEntry(wanted, toEpochMs(AT - HOUR_MS), PENDING);
      const others = [
        await addCase({ origin: 'tracked' }),
        await addCase({ eventTypeId: BIRTHDAY }),
        await addCase({ playerId: OTHER_PLAYER_ID }),
      ];
      for (const other of others) {
        await addEntry(other, toEpochMs(AT - HOUR_MS), MEASURED);
      }

      expect(await historicalCaseStatusesAt(db, PAIR, AT)).toStrictEqual([
        { caseId: wanted, status: 'awaiting_game', statusReason: 'statistics_pending' },
      ]);
    });

    it('[CL-SUI-05] gives an empty list when the pair has no historical case', async () => {
      expect(await historicalCaseStatusesAt(db, PAIR, AT)).toStrictEqual([]);
    });
  },
);
