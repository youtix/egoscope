import { beforeEach, describe, expect, it } from 'vitest';

import { alertSheetOutcomes, createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertAwaitingCase,
  insertDetectedEvent,
  insertEventType,
  insertPlayer,
  insertSheetEvent,
  insertSheetSection,
  insertSheetSnapshot,
  insertSheetUpdate,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { erasedWith, erasurePlan } from './erase-plan';
import { concernedSheetsOf } from './erase-plan-rows';

import type { ErasedWith } from './erase-plan';
import type { AlertSheetSectionRow } from './types';
import type { alertSheetSections, alertSheetUpdates, Database } from '@/lib/db';

// The instant every sheet of these tests was produced; their hours count from it.
const PRODUCED = toEpochMs(Date.UTC(2026, 10, 20, 12, 0));
const HOUR_MS = 3_600_000;
const at = (hours: number): Date => new Date(PRODUCED + hours * HOUR_MS);

// The columns of a section beside the initial one, of a type of its own.
const LATER = { kind: 'later_event', eventTypeId: 'trade-request' } as const;
const CORRECTED = { kind: 'attachment_corrected', detail: { correction: 'player' } } as const;
const NOTHING: ErasedWith = { sheetIds: [], keptSheetIds: [], sectionIds: [], updateIds: [] };

/** What a sheet that keeps its start loses: nothing, but for what the scenario says. */
const LOSES_NOTHING = {
  fate: 'stays',
  sectionIds: [],
  unmarkedSectionIds: [],
  start: null,
  updateIds: [],
  detachedUpdateIds: [],
  outcomeMove: null,
  expectedGameIds: [],
  gameChain: [],
} as const;

describe('the plan of an erasure', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;
  // The event that goes, and another of the player.
  let erased: number;
  let other: number;

  async function newEvent(
    overrides: Parameters<typeof insertDetectedEvent>[1]['overrides'] = {},
  ): Promise<number> {
    const event = await insertDetectedEvent(db, { playerId, overrides });
    return event.id;
  }

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(PRODUCED));
    await insertEventType(db);
    await insertEventType(db, { id: LATER.eventTypeId, name: 'Trade request' });
    ({ id: playerId } = await insertPlayer(db));
    erased = await newEvent();
    other = await newEvent();
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  async function newSheet(): Promise<number> {
    const sheet = await insertAlertSheet(db, { playerId });
    return sheet.id;
  }

  /** A section of the sheet, the initial one unless `overrides` says otherwise. */
  async function newSection(
    alertSheetId: number,
    overrides: Partial<typeof alertSheetSections.$inferInsert> = {},
  ): Promise<AlertSheetSectionRow> {
    return insertSheetSection(db, { alertSheetId, overrides });
  }

  /** The id of the event's row on the section, which it joined `hours` after the production. */
  async function join(
    { id: sectionId }: AlertSheetSectionRow,
    playerEventId: number,
    hours: number,
  ): Promise<number> {
    const overrides = { addedAt: at(hours) };
    const sheetEvent = await insertSheetEvent(db, { sectionId, playerEventId, overrides });
    return sheetEvent.id;
  }

  /** The id of an update entry of the section, dated `hours` after the production. */
  async function entry(
    { alertSheetId, id: alertSheetSectionId }: AlertSheetSectionRow,
    hours: number,
    overrides: Partial<typeof alertSheetUpdates.$inferInsert>,
  ): Promise<number> {
    const values = { alertSheetSectionId, occurredAt: at(hours), ...overrides };
    const update = await insertSheetUpdate(db, { alertSheetId, overrides: values });
    return update.id;
  }

  it('[ALE-30] takes the sheet that the event is alone on, with its sections and all its entries, and names no other sheet of the player', async () => {
    const sheet = await newSheet();
    const initial = await newSection(sheet);
    const later = await newSection(sheet, { ...LATER, vacatedByEventId: other });
    await join(initial, erased, 0);
    const updateIds = [
      await entry(initial, 0, { playerEventId: erased }),
      await entry(later, 1, { ...CORRECTED, playerEventId: other }),
      await entry(initial, 2, { kind: 'caveats_changed' }),
    ];
    await join(await newSection(await newSheet()), other, 0);

    const [rows] = await concernedSheetsOf(db, erased);
    await expect(erasurePlan(db, erased)).resolves.toStrictEqual([{ fate: 'goes', rows }]);
    await expect(erasedWith(db, erased)).resolves.toStrictEqual({
      ...NOTHING,
      sheetIds: [sheet],
      sectionIds: [initial.id, later.id],
      updateIds,
    });
  });

  it('[ALE-30] names nothing for an event on no sheet', async () => {
    await join(await newSection(await newSheet()), other, 0);

    await expect(erasurePlan(db, erased)).resolves.toStrictEqual([]);
    await expect(erasedWith(db, erased)).resolves.toStrictEqual(NOTHING);
  });

  it('[ALE-30] [CL-ALE-16] plans the sheet that the event left and the one it is on, in ascending id', async () => {
    const left = await newSheet();
    await join(await newSection(left), other, 0);
    const vacated = await newSection(left, { ...LATER, vacatedByEventId: erased });
    const current = await newSheet();
    const initial = await newSection(current);
    await join(initial, erased, 2);
    const detail = { ...CORRECTED.detail, newSheetId: current };
    const corrected = await entry(vacated, 2, { ...CORRECTED, detail, playerEventId: erased });

    const [leftRows, currentRows] = await concernedSheetsOf(db, erased);
    await expect(erasurePlan(db, erased)).resolves.toStrictEqual([
      { ...LOSES_NOTHING, rows: leftRows, sectionIds: [vacated.id], updateIds: [corrected] },
      { fate: 'goes', rows: currentRows },
    ]);
    await expect(erasedWith(db, erased)).resolves.toStrictEqual({
      sheetIds: [current],
      keptSheetIds: [left],
      sectionIds: [vacated.id, initial.id],
      updateIds: [corrected],
    });
  });

  it('[ALE-30] gives the sections and the entries of two sheets by ascending id, through a transaction that can neither write nor lock', async () => {
    const [lower, higher] = [await newSheet(), await newSheet()];
    await join(await newSection(higher), other, 0);
    const later = await newSection(higher, LATER);
    await join(later, erased, 1);
    const added = await entry(later, 1, { playerEventId: erased });
    // The rows of the sheet of lower id are written after those of the other.
    const vacated = await newSection(lower, { vacatedByEventId: erased });
    const corrected = await entry(vacated, 1, { ...CORRECTED, playerEventId: erased });
    const before = await concernedSheetsOf(db, erased);

    const answer = await db.transaction(async (tx) => erasedWith(tx, erased), {
      accessMode: 'read only',
    });

    expect(answer).toStrictEqual({
      sheetIds: [lower],
      keptSheetIds: [higher],
      sectionIds: [later.id, vacated.id],
      updateIds: [added, corrected],
    });
    await expect(concernedSheetsOf(db, erased)).resolves.toStrictEqual(before);
  });

  /** The outcome of an event of the case on the section, recorded without a profile. */
  async function outcomeOf(section: AlertSheetSectionRow, eventId: number): Promise<number> {
    const alertSheetEventId = await join(section, eventId, 1);
    const [row] = await db
      .insert(alertSheetOutcomes)
      .values({ alertSheetEventId, recordedAt: at(2) })
      .returning({ id: alertSheetOutcomes.id });
    return row?.id ?? 0;
  }

  it('[ALE-30] [CL-ALE-25] moves the profile after the game and its entry to the dismissed event of lowest id that shares the case', async () => {
    const { id: caseId } = await insertAwaitingCase(db, { playerId });
    const shown = await newEvent({ caseId });
    const dismissed = await newEvent({
      caseId,
      detectedStatus: 'dismissed',
      dismissalReason: 'old_fact',
      dismissedAt: at(1),
    });
    const live = await newEvent({ caseId });
    const initial = await newSection(await newSheet());
    await join(initial, other, 0);
    // Written in the reverse order of the event ids.
    await outcomeOf(initial, live);
    const dismissedOutcome = await outcomeOf(initial, dismissed);
    const outcomeId = await outcomeOf(initial, shown);
    const { id: snapshotId } = await insertSheetSnapshot(db, { owner: { outcomeId } });
    const updateId = await entry(initial, 2, { kind: 'outcome_recorded', playerEventId: shown });

    const [rows] = await concernedSheetsOf(db, shown);
    const outcomeMove = {
      toOutcomeId: dismissedOutcome,
      toEventId: dismissed,
      snapshotId,
      updateId,
    };
    await expect(erasurePlan(db, shown)).resolves.toStrictEqual([
      { ...LOSES_NOTHING, rows, outcomeMove },
    ]);
  });
});
