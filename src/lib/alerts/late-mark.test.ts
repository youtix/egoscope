import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  alertSheetCaveats,
  alertSheetOutcomes,
  alertSheets,
  alertSheetUpdates,
  createTestDatabase,
  games,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertAwaitingCase,
  insertDetectedEvent,
  insertEventType,
  insertExpectedGame,
  insertLeagueSeason,
  insertPlayer,
  insertSheetCaveat,
  insertSheetEvent,
  insertSheetOutcome,
  insertSheetSection,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { close } from './close';

import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 12, 0));
const HOUR_MS = 3_600_000;
const TRADE_REQUEST = 'trade-request';
// Ranks of games of the season by scheduled start: three games a round, a round every three days.
const EARLIEST = 0;
const EARLY = 1;
const LATER = 9;
const LATEST = 24;
// A measured case: a final gap of 0.5 above a final baseline of 12.4 with a deviation of 3.1.
const MEASURED = {
  status: 'measured',
  statusReason: null,
  performanceIndex: 14,
  baselineSeason: '2024-25',
  baselinePhase: 'regular_season',
  baselineGameCount: 9,
  baselineMean: 12.4,
  baselineStandardDeviation: 3.1,
  baselineStatus: 'final',
  baselineIsPartial: false,
  normalizedGap: 0.5,
  gapStatus: 'final',
} as const;

describe('the late mark of a closure', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;
  let gameList: { id: number; start: number }[];

  /** The game of rank `rank` in the season, by scheduled start. */
  const game = (rank: number) => gameList[rank] ?? { id: 0, start: 0 };

  /** A detected event of the player and of `eventTypeId`, on a case measured at the game of rank `rank`. */
  async function measuredEvent(eventTypeId: string, rank: number, overrides = {}): Promise<number> {
    const row = await insertAwaitingCase(db, {
      playerId,
      overrides: { ...MEASURED, eventTypeId, measuredGameId: game(rank).id },
    });
    const event = await insertDetectedEvent(db, {
      playerId,
      overrides: { eventTypeId, caseId: row.id, ...overrides },
    });
    return event.id;
  }

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(AT));
    await insertEventType(db);
    await insertEventType(db, { id: TRADE_REQUEST, name: 'Trade request' });
    ({ id: playerId } = await insertPlayer(db));
    await insertLeagueSeason(db, '2024-25');
    const rows = await db
      .select({ id: games.id, start: games.scheduledStartAt })
      .from(games)
      .orderBy(asc(games.scheduledStartAt), asc(games.id));
    gameList = rows.map((row) => ({ id: row.id, start: row.start.getTime() }));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  // A reopened sheet at its second closure. Its first event, of the initial section, was
  // dismissed after the first closure gave the stored mark against that event's measured
  // game; a trade request in a later section kept the sheet open. The timing instant is
  // the production instant, an hour after the game of rank LATER.
  it.each([
    {
      name: 'a mark stored false, which the expected game would make true',
      isLate: false,
      expectedRank: EARLIEST,
      dismissedRank: LATEST,
      laterRank: EARLY,
      caveats: ['small_sample'] as const,
    },
    {
      name: 'a mark stored true, which the expected game would make false',
      isLate: true,
      expectedRank: LATEST,
      dismissedRank: EARLIEST,
      laterRank: LATEST,
      caveats: ['small_sample', 'late_sheet'] as const,
    },
  ])(
    '[CL-ALE-04] [ALE-24] [CL-ALE-07] keeps $name, with no entry and no caveat change, when the initial section has no event that is not dismissed',
    async ({ isLate, expectedRank, dismissedRank, laterRank, caveats }) => {
      const dismissed = await measuredEvent('media-storm', dismissedRank, {
        detectedStatus: 'dismissed',
        dismissalReason: 'not_an_event',
        dismissedAt: new Date(AT),
      });
      const later = await measuredEvent(TRADE_REQUEST, laterRank);
      const sheet = await insertAlertSheet(db, {
        playerId,
        overrides: { producedAt: new Date(game(LATER).start + HOUR_MS), isLate },
      });
      const initial = await insertSheetSection(db, { alertSheetId: sheet.id });
      const dismissedRow = await insertSheetEvent(db, {
        sectionId: initial.id,
        playerEventId: dismissed,
      });
      const laterSection = await insertSheetSection(db, {
        alertSheetId: sheet.id,
        overrides: { kind: 'later_event', eventTypeId: TRADE_REQUEST },
      });
      await insertSheetEvent(db, { sectionId: laterSection.id, playerEventId: later });
      await insertExpectedGame(db, { alertSheetId: sheet.id, gameId: game(expectedRank).id });
      for (const kind of caveats) {
        await insertSheetCaveat(db, { alertSheetId: sheet.id, overrides: { kind } });
      }
      await insertSheetOutcome(db, { sheetEventId: dismissedRow.id });
      const outcomeOfDismissed = () =>
        db
          .select()
          .from(alertSheetOutcomes)
          .where(eq(alertSheetOutcomes.alertSheetEventId, dismissedRow.id));
      const outcomeBefore = await outcomeOfDismissed();

      const result = await close(db, sheet.id);

      const [marks] = await db
        .select({ status: alertSheets.status, isLate: alertSheets.isLate })
        .from(alertSheets)
        .where(eq(alertSheets.id, sheet.id));
      const caveatRows = await db
        .select({ kind: alertSheetCaveats.kind })
        .from(alertSheetCaveats)
        .where(eq(alertSheetCaveats.alertSheetId, sheet.id))
        .orderBy(asc(alertSheetCaveats.id));
      const entryRows = await db
        .select()
        .from(alertSheetUpdates)
        .where(eq(alertSheetUpdates.alertSheetId, sheet.id))
        .orderBy(asc(alertSheetUpdates.id));
      expect({
        result,
        marks,
        caveats: caveatRows.map((row) => row.kind),
        entries: entryRows.map(({ kind, playerEventId, detail }) => ({
          kind,
          playerEventId,
          detail,
        })),
        outcomeOfDismissed: await outcomeOfDismissed(),
      }).toStrictEqual({
        result: { ok: true, value: 'closed' },
        marks: { status: 'closed', isLate },
        caveats,
        // The entry of the first closure's outcome, then the two of this closure.
        entries: [
          { kind: 'outcome_recorded', playerEventId: dismissed, detail: {} },
          { kind: 'outcome_recorded', playerEventId: later, detail: {} },
          {
            kind: 'status_changed',
            playerEventId: null,
            detail: { from: 'open', to: 'closed' },
          },
        ],
        outcomeOfDismissed: outcomeBefore,
      });
    },
  );
});
