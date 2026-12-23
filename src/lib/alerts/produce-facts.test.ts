import { asc } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase, outboxFacts } from '@/lib/db';
import { markConsumed, pending } from '@/lib/outbox';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertExpectedGame,
  insertLeagueSeason,
  insertMessageFact,
  insertNotificationMessage,
  insertPlayer,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { emitJoiningFact, emitSheetFact, isNotified } from './produce-facts';

import type { JoiningFact, PlacementTrigger } from './produce-facts';
import type { Database, notificationMessages } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const PASS_ID = '6f1c2a34-5b6d-4e7f-8a9b-0c1d2e3f4a5b';
const OWNER: PlacementTrigger = { kind: 'owner_action' };
const PASS: PlacementTrigger = { kind: 'pass', passId: PASS_ID };
const IMPORT: PlacementTrigger = { kind: 'import' };
const NEXT_PASS_ID = '7a2b3c45-6d7e-4f80-9a1b-2c3d4e5f6a7b';
const UPDATE_ID = 41;
const HOUR_MS = 3_600_000;
// The columns that a sent message needs beside its status (TEL-19, CL-TEL-09).
const SENT_COLUMNS = {
  sentAt: new Date(AT),
  text: 'Egoscope · An alert',
  chatId: 700_000_001,
  telegramMessageId: 4101,
} as const;
// Each status of an alert message, the columns it needs beside it, and whether it counts
// the sheet as notified (CL-ALE-17): sent and grouped do, a pending or discarded one does not.
const STATUSES: readonly Readonly<{
  status: (typeof notificationMessages.$inferSelect)['status'];
  columns: Partial<typeof notificationMessages.$inferInsert>;
  isCounted: boolean;
}>[] = [
  { status: 'sent', columns: SENT_COLUMNS, isCounted: true },
  { status: 'grouped', columns: {}, isCounted: true },
  { status: 'to_send', columns: {}, isCounted: false },
  { status: 'deferred', columns: {}, isCounted: false },
  {
    status: 'failed',
    columns: {
      attemptCount: 3,
      firstFailureAt: new Date(AT),
      lastFailureAt: new Date(AT),
      lastFailureKind: 'temporary',
    },
    isCounted: false,
  },
  { status: 'discarded', columns: { discardReason: 'moot' }, isCounted: false },
];

describe('the facts of a sheet’s placement', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let sheetId: number;

  beforeEach(async () => {
    const restoreClock = installFakeClock(fixedClock(AT));
    const database = await createTestDatabase();
    db = database.db;
    const player = await insertPlayer(db);
    ({ id: sheetId } = await insertAlertSheet(db, { playerId: player.id }));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Writes the sheet's alert message with `status` and the columns it needs. */
  async function alertMessage(status: (typeof STATUSES)[number]['status']) {
    const columns = STATUSES.find((entry) => entry.status === status)?.columns ?? {};
    const message = await insertNotificationMessage(db, {
      overrides: { kind: 'alert', status, ...columns },
    });
    await insertMessageFact(db, { message, overrides: { alertSheetId: sheetId } });
  }

  /** The outbox facts, in the order they were written. */
  async function facts() {
    const rows = await db.select().from(outboxFacts).orderBy(asc(outboxFacts.id));
    return rows.map(({ kind, lot2SubjectId, passId }) => ({ kind, lot2SubjectId, passId }));
  }

  /** The outbox facts that no dispatch has consumed yet, oldest first. */
  async function unconsumed() {
    const rows = await pending(db);
    return rows.map(({ kind, lot2SubjectId, passId }) => ({ kind, lot2SubjectId, passId }));
  }

  /** The sheet's alert fact emitted under the pass, then consumed by the dispatch. */
  async function consumedAlertFact() {
    await db.transaction(async (tx) => {
      await emitSheetFact(tx, { kind: 'alert_sheet_produced', subjectId: sheetId }, PASS);
      const [fact] = await tx.select({ id: outboxFacts.id }).from(outboxFacts);
      await markConsumed(tx, [fact?.id ?? 0]);
    });
  }

  const isSheetNotified = async () => db.transaction(async (tx) => isNotified(tx, sheetId));
  /** A joining of the sheet at the current instant: an open sheet with its initial values, unless `overrides` says otherwise. */
  const joiningOf = (overrides: Partial<JoiningFact> = {}): JoiningFact => ({
    sheetId,
    updateId: UPDATE_ID,
    at: new Date(AT),
    wasCanceled: false,
    isInitialFrozen: true,
    ...overrides,
  });

  it.each(STATUSES)(
    '[CL-ALE-17] counts a sheet whose alert message is $status as notified: $isCounted',
    async (entry) => {
      await alertMessage(entry.status);
      expect(await isSheetNotified()).toBe(entry.isCounted);
    },
  );

  it('[CL-ALE-17] does not count a sheet without an alert message, whatever message another sheet has', async () => {
    const message = await insertNotificationMessage(db, {
      overrides: { kind: 'alert', status: 'sent', ...SENT_COLUMNS },
    });
    const otherPlayer = await insertPlayer(db, { source: 'p02' });
    const other = await insertAlertSheet(db, { playerId: otherPlayer.id });
    await insertMessageFact(db, { message, overrides: { alertSheetId: other.id } });
    expect(await isSheetNotified()).toBe(false);
  });

  it('[CL-ALE-17] does not count a sheet as notified by a sent message of another kind that names it', async () => {
    const message = await insertNotificationMessage(db, {
      overrides: { kind: 'alert_update', status: 'sent', ...SENT_COLUMNS },
    });
    await insertMessageFact(db, { message, overrides: { alertSheetId: sheetId } });
    expect(await isSheetNotified()).toBe(false);
  });

  it('[TEL-18] [CL-ALE-09] emits no fact after the owner’s action, under the pass after a detection pass, and with no pass after an import, once per kind and subject', async () => {
    const produced = { kind: 'alert_sheet_produced', subjectId: sheetId } as const;
    const updated = { kind: 'alert_sheet_updated', subjectId: UPDATE_ID } as const;
    await db.transaction(async (tx) => {
      await emitSheetFact(tx, produced, OWNER);
      await emitSheetFact(tx, produced, PASS);
      await emitSheetFact(tx, produced, IMPORT);
      await emitSheetFact(tx, updated, IMPORT);
    });
    expect(await facts()).toStrictEqual([
      { kind: 'alert_sheet_produced', lot2SubjectId: sheetId, passId: PASS_ID },
      { kind: 'alert_sheet_updated', lot2SubjectId: UPDATE_ID, passId: null },
    ]);
  });

  it('[TEL-12] [CL-ALE-17] makes a joining of a notified sheet an alert update about its entry, a canceled one included', async () => {
    await alertMessage('sent');
    const joining = joiningOf({ wasCanceled: true });
    await db.transaction(async (tx) => emitJoiningFact(tx, joining, PASS));
    expect(await facts()).toStrictEqual([
      { kind: 'alert_sheet_updated', lot2SubjectId: UPDATE_ID, passId: PASS_ID },
    ]);
  });

  it('[TEL-11] [CL-ALE-14] makes the reopening of a canceled sheet never notified its alert, once its initial values are in', async () => {
    await alertMessage('discarded');
    const joining = joiningOf({ wasCanceled: true, isInitialFrozen: false });
    await db.transaction(async (tx) => emitJoiningFact(tx, joining, PASS));
    expect(await facts()).toStrictEqual([]);
    await db.transaction(async (tx) =>
      emitJoiningFact(tx, { ...joining, isInitialFrozen: true }, PASS),
    );
    expect(await facts()).toStrictEqual([
      { kind: 'alert_sheet_produced', lot2SubjectId: sheetId, passId: PASS_ID },
    ]);
  });

  it('[TEL-11] [CL-ALE-14] emits the alert again when a canceled sheet never notified reopens after the dispatch consumed its first fact, and not after the owner’s action', async () => {
    await consumedAlertFact();
    await alertMessage('discarded');
    const reopening = joiningOf({ wasCanceled: true });
    await db.transaction(async (tx) => emitJoiningFact(tx, reopening, OWNER));
    expect([await facts(), await unconsumed()]).toStrictEqual([
      [{ kind: 'alert_sheet_produced', lot2SubjectId: sheetId, passId: PASS_ID }],
      [],
    ]);
    const nextPass: PlacementTrigger = { kind: 'pass', passId: NEXT_PASS_ID };
    await db.transaction(async (tx) => emitJoiningFact(tx, reopening, nextPass));
    expect(await unconsumed()).toStrictEqual([
      { kind: 'alert_sheet_produced', lot2SubjectId: sheetId, passId: NEXT_PASS_ID },
    ]);
    expect(await facts()).toHaveLength(1);
  });

  it('[CL-ALE-17] emits nothing for a joining of an open sheet whose alert is still to send', async () => {
    await alertMessage('to_send');
    const joining = joiningOf();
    await db.transaction(async (tx) => emitJoiningFact(tx, joining, PASS));
    expect(await facts()).toStrictEqual([]);
  });
});

describe(
  'the alert update of a joining and its game’s tip-off',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;
    let sheetId: number;
    let tipOff: number;

    beforeEach(async () => {
      const restoreClock = installFakeClock(fixedClock(AT));
      const database = await createTestDatabase();
      db = database.db;
      await insertLeagueSeason(db, '2026-27');
      const player = await insertPlayer(db);
      const nov7 = await teamOneGameOn(db, '2026-11-07');
      const nov10 = await teamOneGameOn(db, '2026-11-10');
      tipOff = nov10.scheduledStartAt;
      // Another sheet of the player, written first, still ends on the game of the 7th.
      const other = await insertAlertSheet(db, { playerId: player.id });
      await insertExpectedGame(db, { alertSheetId: other.id, gameId: nov7.gameId });
      ({ id: sheetId } = await insertAlertSheet(db, { playerId: player.id }));
      // The game of the 7th, played before AT, was the sheet's expected game until it moved.
      await insertExpectedGame(db, {
        alertSheetId: sheetId,
        gameId: nov7.gameId,
        overrides: {
          state: 'superseded',
          supersededAt: new Date(AT),
          supersessionReason: 'postponed',
        },
      });
      await insertExpectedGame(db, { alertSheetId: sheetId, gameId: nov10.gameId });
      const message = await insertNotificationMessage(db, {
        overrides: { kind: 'alert', status: 'sent', ...SENT_COLUMNS },
      });
      await insertMessageFact(db, { message, overrides: { alertSheetId: sheetId } });
      return async () => {
        restoreClock();
        await database.close();
      };
    }, DATABASE_TEST_TIMEOUT_MS);

    /** A joining of the notified sheet at `instant`. */
    const joiningAt = (instant: number): JoiningFact => ({
      sheetId,
      updateId: UPDATE_ID,
      at: new Date(instant),
      wasCanceled: false,
      isInitialFrozen: true,
    });

    it('[TEL-12] [CL-TEL-05] makes a joining known before the tip-off of the sheet’s own current game an alert update, and one at or after it none', async () => {
      await db.transaction(async (tx) => {
        await emitJoiningFact(tx, joiningAt(tipOff), PASS);
        await emitJoiningFact(tx, joiningAt(tipOff + HOUR_MS), PASS);
      });
      const written = async () => db.select({ kind: outboxFacts.kind }).from(outboxFacts);
      expect(await written()).toStrictEqual([]);
      await db.transaction(async (tx) => emitJoiningFact(tx, joiningAt(tipOff - 1), PASS));
      expect(await written()).toStrictEqual([{ kind: 'alert_sheet_updated' }]);
    });
  },
);
