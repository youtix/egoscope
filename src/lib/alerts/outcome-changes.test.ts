import { and, asc, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  alertSheetEvents,
  alertSheetOutcomes,
  alertSheets,
  alertSheetSnapshots,
  alertSheetUpdates,
  cases,
  createTestDatabase,
  events,
  games,
  trackedCases,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertAwaitingCase,
  insertDetectedEvent,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  insertSheetEvent,
  insertSheetOutcome,
  insertSheetSection,
  insertSheetSnapshot,
  insertTrackedCase,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { recordOutcomeChange } from './outcome-changes';
import { get } from './sheet-detail';

import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 12, 0));
// The game-tracking run that logs a change, an hour after the closure that recorded the outcome.
const RUN_AT = toEpochMs(Date.UTC(2026, 10, 20, 13, 0));
// A measured case showing a final gap of 0.5 above a final baseline of 12.4 with a
// deviation of 3.1, as `insertSheetOutcome` stores it, with the category confirmed.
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
// The doubles next above 12.4 and 3.1, which differ from them in their last bit alone.
const MEAN_PLUS_LAST_BIT = 12.4 + 2 ** -49;
const DEVIATION_PLUS_LAST_BIT = 3.1 + 2 ** -51;
const UNCATEGORIZED = { shownCategory: null } as const;
const GAP_WAS = { field: 'gap', previous: { value: 0.5, status: 'final' } };
const BASELINE_WAS = {
  field: 'baseline',
  previous: { mean: 12.4, deviation: 3.1, status: 'final' },
};

describe('the later changes of the outcomes', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;
  let gameIds: number[];

  /** A case of the player measured at the game of rank `rank`, then `overrides`. */
  async function caseAt(rank: number, overrides = {}): Promise<number> {
    const measuredGameId = gameIds[rank] ?? 0;
    const row = await insertAwaitingCase(db, {
      playerId,
      overrides: { ...MEASURED, measuredGameId, ...overrides },
    });
    return row.id;
  }

  /** A detected event of the player on the case. */
  async function eventOn(caseId: number): Promise<number> {
    const row = await insertDetectedEvent(db, { playerId, overrides: { caseId } });
    return row.id;
  }

  /** A closed sheet whose section holds the events given, its sheet-event rows written in that order. */
  async function closedSheetOf(eventIds: readonly number[]) {
    const sheet = await insertAlertSheet(db, { playerId, overrides: { status: 'closed' } });
    const section = await insertSheetSection(db, { alertSheetId: sheet.id });
    const sheetEventIds: number[] = [];
    for (const playerEventId of eventIds) {
      const row = await insertSheetEvent(db, { sectionId: section.id, playerEventId });
      sheetEventIds.push(row.id);
    }
    return { sheetId: sheet.id, sheetEventIds };
  }

  /** A closed sheet of one event on the case, whose outcome stores the values a measured case shows, then `stored`, with its profile after. */
  async function closedSheetOn(caseId: number, stored = {}) {
    const eventId = await eventOn(caseId);
    const { sheetId, sheetEventIds } = await closedSheetOf([eventId]);
    const outcome = await insertSheetOutcome(db, {
      sheetEventId: sheetEventIds[0] ?? 0,
      overrides: stored,
    });
    await insertSheetSnapshot(db, { owner: { outcomeId: outcome.id } });
    return { sheetId, eventId };
  }

  /**
   * A case measured at the first game, categorized confirmed, as its outcomes store it. An
   * untracked case is written first, so that the identifier of the tracked case differs from
   * its case's: a read that joins on the wrong column finds no category.
   */
  async function confirmedCase(): Promise<number> {
    await caseAt(1);
    const caseId = await caseAt(0);
    await insertTrackedCase(db, { caseId, overrides: { category: 'confirmed' } });
    return caseId;
  }

  /** The `outcome_value_changed` entries of the sheet, in order, as [event, detail]. */
  async function changesOf(sheetId: number) {
    const rows = await db
      .select({ eventId: alertSheetUpdates.playerEventId, detail: alertSheetUpdates.detail })
      .from(alertSheetUpdates)
      .where(
        and(
          eq(alertSheetUpdates.alertSheetId, sheetId),
          eq(alertSheetUpdates.kind, 'outcome_value_changed'),
        ),
      )
      .orderBy(asc(alertSheetUpdates.id));
    return rows.map(({ eventId, detail }) => [eventId, detail]);
  }

  /** Every outcome, entry and snapshot, each outcome with the version of its row, to show that a run wrote nothing. */
  const everything = async () => ({
    outcomes: await db
      .select({ row: alertSheetOutcomes, version: sql<string>`xmin::text` })
      .from(alertSheetOutcomes)
      .orderBy(asc(alertSheetOutcomes.id)),
    snapshots: await db.select().from(alertSheetSnapshots).orderBy(asc(alertSheetSnapshots.id)),
    entries: await db.select().from(alertSheetUpdates).orderBy(asc(alertSheetUpdates.id)),
  });

  /** The invariant of each run (CL-ALE-12): every outcome stores the live values of its event's current case. */
  async function expectStoredEqualsLive() {
    const rows = await db
      .select({
        stored: sql<string>`json_build_array(${alertSheetOutcomes.shownGap}, ${alertSheetOutcomes.shownGapStatus}, ${alertSheetOutcomes.shownBaselineMean}, ${alertSheetOutcomes.shownBaselineDeviation}, ${alertSheetOutcomes.shownBaselineStatus}, ${alertSheetOutcomes.shownCategory})::text`,
        live: sql<string>`json_build_array(${cases.normalizedGap}, ${cases.gapStatus}, ${cases.baselineMean}, ${cases.baselineStandardDeviation}, ${cases.baselineStatus}, ${trackedCases.category})::text`,
      })
      .from(alertSheetOutcomes)
      .innerJoin(alertSheetEvents, eq(alertSheetEvents.id, alertSheetOutcomes.alertSheetEventId))
      .innerJoin(events, eq(events.id, alertSheetEvents.playerEventId))
      .leftJoin(cases, eq(cases.id, events.caseId))
      .leftJoin(trackedCases, eq(trackedCases.caseId, events.caseId));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.map((row) => row.stored)).toStrictEqual(rows.map((row) => row.live));
  }

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(AT));
    await insertEventType(db);
    ({ id: playerId } = await insertPlayer(db));
    await insertLeagueSeason(db, '2024-25');
    const rows = await db
      .select({ id: games.id })
      .from(games)
      .orderBy(asc(games.scheduledStartAt), asc(games.id));
    gameIds = rows.map((row) => row.id);
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[ALE-27] [CL-ALE-12] logs each changed value with the one it showed, stores the live ones, logs nothing at the next run and never touches the profile after the case', async () => {
    const caseId = await confirmedCase();
    const { sheetId, eventId } = await closedSheetOn(caseId);
    // A recalculation changes the gap and the baseline, and the category follows.
    await db
      .update(cases)
      .set({ normalizedGap: 0.75, baselineStandardDeviation: 3.25 })
      .where(eq(cases.id, caseId));
    await db
      .update(trackedCases)
      .set({ category: 'refuted' })
      .where(eq(trackedCases.caseId, caseId));
    const snapshots = await db.select().from(alertSheetSnapshots);

    // Until the next run, the sheet shows the new value with no entry.
    const shown = await get(db, sheetId);
    expect([
      shown.ok && shown.value.outcomes[0]?.currentCase,
      await changesOf(sheetId),
    ]).toMatchObject([{ normalizedGap: 0.75 }, []]);

    const restoreClock = installFakeClock(fixedClock(RUN_AT));
    await recordOutcomeChange(db);
    restoreClock();

    const [entry] = await db
      .select()
      .from(alertSheetUpdates)
      .where(eq(alertSheetUpdates.kind, 'outcome_value_changed'))
      .orderBy(asc(alertSheetUpdates.id));
    expect([entry?.playerEventId, entry?.occurredAt]).toStrictEqual([eventId, new Date(RUN_AT)]);
    expect(await changesOf(sheetId)).toStrictEqual([
      [eventId, GAP_WAS],
      [eventId, BASELINE_WAS],
      [eventId, { field: 'category', previous: 'confirmed' }],
    ]);
    await expectStoredEqualsLive();
    const logged = await everything();
    await recordOutcomeChange(db);
    expect([await everything(), logged.snapshots]).toStrictEqual([logged, snapshots]);
  });

  it.each([
    {
      change: 'a provisional gap that becomes final',
      stored: { shownGapStatus: 'provisional' },
      live: {},
      detail: { field: 'gap', previous: { value: 0.5, status: 'provisional' } },
    },
    {
      change: 'a gap changed in its sixth decimal',
      stored: {},
      live: { normalizedGap: 0.500001 },
      detail: GAP_WAS,
    },
    {
      change: 'a gap of 0.1 + 0.2 against a stored 0.3, which differ in their last bit',
      stored: { shownGap: 0.3 },
      live: { normalizedGap: 0.1 + 0.2 },
      detail: { field: 'gap', previous: { value: 0.3, status: 'final' } },
    },
    {
      change: "a baseline's mean that differs in its last bit",
      stored: {},
      live: { baselineMean: MEAN_PLUS_LAST_BIT },
      detail: BASELINE_WAS,
    },
    {
      change: "a baseline's deviation that differs in its last bit",
      stored: {},
      live: { baselineStandardDeviation: DEVIATION_PLUS_LAST_BIT },
      detail: BASELINE_WAS,
    },
    {
      change: 'a gap that appears',
      stored: { shownGap: null, shownGapStatus: null },
      live: {},
      detail: { field: 'gap', previous: null },
    },
    {
      change: 'a gap that the case no longer has',
      stored: {},
      live: {
        status: 'not_measurable',
        statusReason: 'box_score_unavailable',
        normalizedGap: null,
        gapStatus: null,
      },
      detail: GAP_WAS,
    },
    {
      change: "a baseline's mean",
      stored: {},
      live: { baselineMean: 12.41 },
      detail: BASELINE_WAS,
    },
    {
      change: "a baseline's deviation",
      stored: {},
      live: { baselineStandardDeviation: 3.12 },
      detail: BASELINE_WAS,
    },
    {
      change: "a baseline's status",
      stored: {},
      live: { baselineStatus: 'provisional' },
      detail: BASELINE_WAS,
    },
    {
      change: 'a category that appears',
      stored: UNCATEGORIZED,
      live: {},
      detail: { field: 'category', previous: null },
    },
  ] as const)(
    '[ALE-27] [CL-ALE-12] logs $change, and that alone',
    async ({ stored, live, detail }) => {
      const caseId = await confirmedCase();
      const { sheetId, eventId } = await closedSheetOn(caseId, stored);
      // A new performance index, which the outcome does not log, comes with every change.
      await db
        .update(cases)
        .set({ performanceIndex: 15, ...live })
        .where(eq(cases.id, caseId));

      await recordOutcomeChange(db);

      expect(await changesOf(sheetId)).toStrictEqual([[eventId, detail]]);
      await expectStoredEqualsLive();
    },
  );

  it('[ALE-27] [CL-ALE-12] logs the values of the new case after a regrouping, a category that goes included', async () => {
    const caseId = await confirmedCase();
    const { sheetId, eventId } = await closedSheetOn(caseId);
    const regrouped = await caseAt(1, { normalizedGap: -0.2, baselineMean: 10 });
    await db.update(events).set({ caseId: regrouped }).where(eq(events.id, eventId));

    await recordOutcomeChange(db);

    expect(await changesOf(sheetId)).toStrictEqual([
      [eventId, GAP_WAS],
      [eventId, BASELINE_WAS],
      [eventId, { field: 'category', previous: 'confirmed' }],
    ]);
    await expectStoredEqualsLive();
  });

  it("[ALE-27] [CL-ALE-12] compares the kept event's outcome after a merge with its own stored values", async () => {
    const keptCase = await caseAt(0);
    const absorbedCase = await caseAt(1, { normalizedGap: 1.1, baselineMean: 9 });
    const kept = await eventOn(keptCase);
    const absorbed = await eventOn(absorbedCase);
    const { sheetId, sheetEventIds } = await closedSheetOf([kept, absorbed]);
    const [keptRow = 0, absorbedRow = 0] = sheetEventIds;
    await insertSheetOutcome(db, { sheetEventId: keptRow, overrides: UNCATEGORIZED });
    await insertSheetOutcome(db, {
      sheetEventId: absorbedRow,
      overrides: { shownGap: 1.1, shownBaselineMean: 9, ...UNCATEGORIZED },
    });
    // The merge deletes the absorbed event's sheet event, its outcome with it, and the kept event takes its case.
    await db.delete(alertSheetEvents).where(eq(alertSheetEvents.id, absorbedRow));
    await db.update(events).set({ caseId: absorbedCase }).where(eq(events.id, kept));

    await recordOutcomeChange(db);

    expect(await changesOf(sheetId)).toStrictEqual([
      [kept, GAP_WAS],
      [kept, BASELINE_WAS],
    ]);
    await expectStoredEqualsLive();
  });

  it('[ALE-27] [CL-ALE-12] logs a shared case once per sheet, on the outcome it shows, stores the values on every outcome, and logs nothing once the shown event goes', async () => {
    const caseId = await caseAt(0);
    const first = await eventOn(caseId);
    const second = await eventOn(caseId);
    const elsewhere = await eventOn(caseId);
    // The sheet-event rows in the reverse order of their events.
    const { sheetId, sheetEventIds } = await closedSheetOf([second, first]);
    const other = await closedSheetOf([elsewhere]);
    for (const sheetEventId of [...sheetEventIds, ...other.sheetEventIds]) {
      await insertSheetOutcome(db, { sheetEventId, overrides: UNCATEGORIZED });
    }
    await db.update(cases).set({ normalizedGap: 0.9 }).where(eq(cases.id, caseId));

    await recordOutcomeChange(db);

    const gaps = await db.select({ gap: alertSheetOutcomes.shownGap }).from(alertSheetOutcomes);
    expect([await changesOf(sheetId), await changesOf(other.sheetId), gaps]).toStrictEqual([
      [[first, GAP_WAS]],
      [[elsewhere, GAP_WAS]],
      [{ gap: 0.9 }, { gap: 0.9 }, { gap: 0.9 }],
    ]);
    await expectStoredEqualsLive();
    // The shown event is withdrawn: its sheet event goes, its outcome with it.
    await db.delete(alertSheetEvents).where(eq(alertSheetEvents.id, sheetEventIds[1] ?? 0));
    const logged = await everything();
    await recordOutcomeChange(db);
    expect(await everything()).toStrictEqual(logged);
  });

  it('[CL-ALE-06] [CL-ALE-12] keeps comparing the outcome of a closed sheet that is then canceled', async () => {
    const caseId = await confirmedCase();
    const { sheetId, eventId } = await closedSheetOn(caseId);
    await db
      .update(alertSheets)
      .set({ status: 'canceled', cancellationReason: 'all_events_dismissed' })
      .where(eq(alertSheets.id, sheetId));
    await db.update(cases).set({ normalizedGap: 0.2 }).where(eq(cases.id, caseId));

    await recordOutcomeChange(db);

    expect(await changesOf(sheetId)).toStrictEqual([[eventId, GAP_WAS]]);
    await expectStoredEqualsLive();
  });
});
