import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { alertSheetSections, createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertDetectedEvent,
  insertEventType,
  insertPlayer,
  insertSheetEvent,
  insertSheetSection,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { clearMarkOfJoined, markSectionLeft } from './membership-marks';

import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 12, 0));
const TRADE_REQUEST = 'trade-request';

type Section = typeof alertSheetSections.$inferSelect;

/** The rows as they were, but for the mark of the section `sectionId`. */
const withMark = (
  rows: readonly Section[],
  sectionId: number,
  vacatedByEventId: number | null,
): readonly Section[] =>
  rows.map((row) => (row.id === sectionId ? { ...row, vacatedByEventId } : row));

describe('the marks of the sections left and joined', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(AT));
    await insertEventType(db);
    await insertEventType(db, { id: TRADE_REQUEST, name: 'Trade request' });
    ({ id: playerId } = await insertPlayer(db));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A detected event of the player, on no sheet yet. */
  async function newEvent(
    overrides: Parameters<typeof insertDetectedEvent>[1]['overrides'] = {},
  ): Promise<number> {
    const event = await insertDetectedEvent(db, { playerId, overrides });
    return event.id;
  }

  /** A sheet with its initial section and a later one, both empty and unmarked. */
  async function newSheet(
    laterKind: Section['kind'] = 'later_event',
  ): Promise<Readonly<{ initial: number; later: number }>> {
    const { id: alertSheetId } = await insertAlertSheet(db, { playerId });
    const initial = await insertSheetSection(db, { alertSheetId });
    const later = await insertSheetSection(db, {
      alertSheetId,
      overrides: { kind: laterKind, eventTypeId: TRADE_REQUEST },
    });
    return { initial: initial.id, later: later.id };
  }

  async function place(sectionId: number, playerEventId: number): Promise<void> {
    await insertSheetEvent(db, { sectionId, playerEventId });
  }

  async function mark(sectionId: number, vacatedByEventId: number): Promise<void> {
    await db
      .update(alertSheetSections)
      .set({ vacatedByEventId })
      .where(eq(alertSheetSections.id, sectionId));
  }

  /** Every section of every sheet, in ascending id. */
  async function sections(): Promise<readonly Section[]> {
    return db.select().from(alertSheetSections).orderBy(asc(alertSheetSections.id));
  }

  async function leave(departure: Parameters<typeof markSectionLeft>[1]): Promise<void> {
    await db.transaction(async (tx) => markSectionLeft(tx, departure));
  }

  async function join(sectionId: number): Promise<void> {
    await db.transaction(async (tx) => clearMarkOfJoined(tx, sectionId));
  }

  it('[ALE-31] [CL-ALE-16] marks a later section that the corrected event left empty with that event', async () => {
    const [sheet, newSheetOfEvent, corrected] = [
      await newSheet(),
      await newSheet(),
      await newEvent(),
    ];
    await place(newSheetOfEvent.initial, corrected);
    const before = await sections();
    await leave({ sectionId: sheet.later, wasProducedFor: false, vacatedByEventId: corrected });
    expect(await sections()).toStrictEqual(withMark(before, sheet.later, corrected));
  });

  it('[ALE-31] [CL-ALE-16] marks a section that the absorbed event of a merge left empty with the kept event', async () => {
    const [sheet, keptSheet] = [await newSheet(), await newSheet()];
    const [, kept] = [await newEvent(), await newEvent()];
    await place(keptSheet.initial, kept);
    const before = await sections();
    await leave({ sectionId: sheet.later, wasProducedFor: false, vacatedByEventId: kept });
    expect(await sections()).toStrictEqual(withMark(before, sheet.later, kept));
  });

  it('[ALE-31] [CL-ALE-16] counts a dismissed event that stays as an event left in its section', async () => {
    const sheet = await newSheet();
    await newSheet();
    const dismissed = await newEvent({
      detectedStatus: 'dismissed',
      dismissalReason: 'old_fact',
      dismissedAt: new Date(AT),
    });
    await place(sheet.later, dismissed);
    const before = await sections();
    await leave({
      sectionId: sheet.later,
      wasProducedFor: false,
      vacatedByEventId: await newEvent(),
    });
    expect(await sections()).toStrictEqual(before);
  });

  it('[ALE-31] [CL-ALE-16] gives no mark to a later section where an event stays, even when the sheet was produced for the one that left', async () => {
    const sheet = await newSheet();
    await newSheet();
    await place(sheet.later, await newEvent());
    const before = await sections();
    await leave({
      sectionId: sheet.later,
      wasProducedFor: true,
      vacatedByEventId: await newEvent(),
    });
    expect(await sections()).toStrictEqual(before);
  });

  it('[ALE-31] [CL-ALE-16] marks the initial section, events staying in it, when the sheet was produced for the one that left', async () => {
    const [sheet, corrected] = [await newSheet(), await newEvent()];
    await newSheet();
    await place(sheet.initial, await newEvent());
    const before = await sections();
    await leave({ sectionId: sheet.initial, wasProducedFor: true, vacatedByEventId: corrected });
    expect(await sections()).toStrictEqual(withMark(before, sheet.initial, corrected));
  });

  it('[ALE-31] [CL-ALE-16] gives no mark to the initial section where an event stays when the sheet was not produced for the one that left', async () => {
    const sheet = await newSheet();
    await newSheet();
    await place(sheet.initial, await newEvent());
    const before = await sections();
    await leave({
      sectionId: sheet.initial,
      wasProducedFor: false,
      vacatedByEventId: await newEvent(),
    });
    expect(await sections()).toStrictEqual(before);
  });

  it('[ALE-31] [CL-ALE-16] marks the initial section left empty, though the sheet was not produced for the event that left', async () => {
    const [sheet, otherSheet, corrected] = [await newSheet(), await newSheet(), await newEvent()];
    await place(otherSheet.initial, corrected);
    const before = await sections();
    await leave({ sectionId: sheet.initial, wasProducedFor: false, vacatedByEventId: corrected });
    expect(await sections()).toStrictEqual(withMark(before, sheet.initial, corrected));
  });

  it.each([
    { wasProducedFor: true, staying: 1 },
    { wasProducedFor: false, staying: 0 },
  ])(
    '[ALE-31] [CL-ALE-16] keeps the mark of an initial section already marked ($staying events staying, produced for: $wasProducedFor)',
    async ({ wasProducedFor, staying }) => {
      const sheet = await newSheet();
      await newSheet();
      await mark(sheet.initial, await newEvent());
      for (let count = 0; count < staying; count += 1) {
        await place(sheet.initial, await newEvent());
      }
      const before = await sections();
      await leave({
        sectionId: sheet.initial,
        wasProducedFor,
        vacatedByEventId: await newEvent(),
      });
      expect(await sections()).toStrictEqual(before);
    },
  );

  /** A sheet of the kind of later section, and another one, every section of both marked. */
  async function markedSheets(laterKind: Section['kind']) {
    const [sheet, otherSheet] = [await newSheet(laterKind), await newSheet()];
    const vacating = await newEvent();
    for (const sectionId of [sheet.initial, sheet.later, otherSheet.initial, otherSheet.later]) {
      await mark(sectionId, vacating);
    }
    return sheet;
  }

  it.each(['later_event', 'type_change'] as const)(
    '[ALE-31] [CL-ALE-16] clears the mark of a %s section that an event joins',
    async (kind) => {
      const sheet = await markedSheets(kind);
      const before = await sections();
      await join(sheet.later);
      expect(await sections()).toStrictEqual(withMark(before, sheet.later, null));
    },
  );

  it('[ALE-31] [CL-ALE-16] keeps the mark of the initial section that an event joins', async () => {
    const sheet = await markedSheets('later_event');
    const before = await sections();
    await join(sheet.initial);
    expect(await sections()).toStrictEqual(before);
  });

  it('[CL-ALE-16] leaves a section with no mark as it is when an event joins it', async () => {
    const sheet = await newSheet();
    const before = await sections();
    await join(sheet.later);
    expect(await sections()).toStrictEqual(before);
  });
});
