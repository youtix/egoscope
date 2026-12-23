import { asc } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase, outboxFacts } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertMessageFact,
  insertNotificationMessage,
  insertPlayer,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { emitJoiningFact, emitSheetFact, isNotified } from './produce-facts';

import type { PlacementTrigger } from './produce-facts';
import type { Database, notificationMessages } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const PASS_ID = '6f1c2a34-5b6d-4e7f-8a9b-0c1d2e3f4a5b';
const OWNER: PlacementTrigger = { kind: 'owner_action' };
const PASS: PlacementTrigger = { kind: 'pass', passId: PASS_ID };
const IMPORT: PlacementTrigger = { kind: 'import' };
const UPDATE_ID = 41;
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

  const isSheetNotified = async () => db.transaction(async (tx) => isNotified(tx, sheetId));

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
    const joining = { sheetId, updateId: UPDATE_ID, wasCanceled: true, isInitialFrozen: true };
    await db.transaction(async (tx) => emitJoiningFact(tx, joining, PASS));
    expect(await facts()).toStrictEqual([
      { kind: 'alert_sheet_updated', lot2SubjectId: UPDATE_ID, passId: PASS_ID },
    ]);
  });

  it('[TEL-11] [CL-ALE-14] makes the reopening of a canceled sheet never notified its alert, once its initial values are in', async () => {
    await alertMessage('discarded');
    const joining = { sheetId, updateId: UPDATE_ID, wasCanceled: true, isInitialFrozen: false };
    await db.transaction(async (tx) => emitJoiningFact(tx, joining, PASS));
    expect(await facts()).toStrictEqual([]);
    await db.transaction(async (tx) =>
      emitJoiningFact(tx, { ...joining, isInitialFrozen: true }, PASS),
    );
    expect(await facts()).toStrictEqual([
      { kind: 'alert_sheet_produced', lot2SubjectId: sheetId, passId: PASS_ID },
    ]);
  });

  it('[CL-ALE-17] emits nothing for a joining of an open sheet whose alert is still to send', async () => {
    await alertMessage('to_send');
    const joining = { sheetId, updateId: UPDATE_ID, wasCanceled: false, isInitialFrozen: true };
    await db.transaction(async (tx) => emitJoiningFact(tx, joining, PASS));
    expect(await facts()).toStrictEqual([]);
  });
});
