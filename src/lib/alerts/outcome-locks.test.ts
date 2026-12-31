// The transactions of the later changes of the outcomes: what each one locks, in which
// order, and what it compares again under its locks. The changes themselves are tested in
// outcome-changes.test.ts.
import { asc, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  alertSheetOutcomes,
  alertSheets,
  alertSheetUpdates,
  cases,
  createTestDatabase,
  games,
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
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { recordOutcomeChange } from './outcome-changes';

import type { Database, Transaction } from '@/lib/db';

const LOW_ID = '1b4e28ba-2fa1-41d2-883f-0016d3cca427';
const HIGH_ID = 'e4f8c2a0-7d3b-4c19-9a6e-5b2d8f1c3e70';
const RUN_AT = toEpochMs(Date.UTC(2026, 10, 20, 13, 0));
const MINUTE_MS = 60_000;
// The gap that `insertSheetOutcome` stores, and the entry that logs its change.
const STORED_GAP = 0.5;
const GAP_WAS = { field: 'gap', previous: { value: STORED_GAP, status: 'final' } };
// A measured case whose baseline is the one that `insertSheetOutcome` stores.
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
  gapStatus: 'final',
} as const;

const PLAYER_LOCK =
  'select "id" from "followed_players" where "followed_players"."id" = $1 for no key update';
const SHEET_LOCK = 'select "id" from "alert_sheets" where "alert_sheets"."id" = $1 for update';
const OUTCOMES_LOCK =
  'outcomes where "alert_sheets"."id" = $1 order by "alert_sheet_outcomes"."id" asc for update of "alert_sheet_outcomes"';

type Statement = Readonly<{ query: string; params: readonly unknown[] }>;

/** Notes every statement that `session` sends from now on, as its query logger receives it. */
function recordStatements(session: Transaction, statements: Statement[]): void {
  Object.assign(session._.session, {
    logger: {
      logQuery: (query: string, params: readonly unknown[]) => {
        statements.push({ query, params });
      },
    },
  });
}

/** The statements that lock, each with its parameters, and those that write, by their table, in order. */
function locksAndWrites(statements: readonly Statement[]) {
  return statements.flatMap(({ query, params }) => {
    const write = /^(?:update|insert into|delete from) "\w+"/u.exec(query);
    if (write !== null) {
      return [[write[0]]];
    }
    // The columns and the joins of the read of the outcomes are left out.
    const text = query.replace(
      /^select .+ from "alert_sheet_outcomes" .+ where /u,
      'outcomes where ',
    );
    return / for (?:no key update|update|key share|share)\b/u.test(query)
      ? [[text, ...params]]
      : [];
  });
}

describe('the transactions of the later changes', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  type Sheet = Readonly<{ sheetId: number; sectionId: number; playerId: string }>;

  let db: Database;
  let gameIds: number[];

  /** A closed sheet of the player, with its initial section. */
  async function closedSheet(playerId: string): Promise<Sheet> {
    const { id: sheetId } = await insertAlertSheet(db, {
      playerId,
      overrides: { status: 'closed' },
    });
    const { id: sectionId } = await insertSheetSection(db, { alertSheetId: sheetId });
    return { sheetId, sectionId, playerId };
  }

  /** A case of the player measured at a game that no other case has, whose live gap is `normalizedGap`. */
  async function caseOf(playerId: string, normalizedGap: number): Promise<number> {
    const overrides = { ...MEASURED, measuredGameId: gameIds.shift() ?? 0, normalizedGap };
    const row = await insertAwaitingCase(db, { playerId, overrides });
    return row.id;
  }

  /** An event of the case on the sheet, whose outcome stores the gap `shownGap`. */
  async function outcomeOn(sheet: Sheet, caseId: number, shownGap = STORED_GAP) {
    const { sectionId, playerId } = sheet;
    const event = await insertDetectedEvent(db, { playerId, overrides: { caseId } });
    const { id: sheetEventId } = await insertSheetEvent(db, { sectionId, playerEventId: event.id });
    await insertSheetOutcome(db, { sheetEventId, overrides: { shownGap, shownCategory: null } });
    return event.id;
  }

  /** A closed sheet of one event, whose outcome stores a gap of 0.5 and whose case now has the gap `gap`. */
  async function sheetWith(playerId: string, gap: number) {
    const sheet = await closedSheet(playerId);
    const caseId = await caseOf(playerId, gap);
    return { ...sheet, caseId, eventId: await outcomeOn(sheet, caseId) };
  }

  /** The gap that each outcome stores, with the version of its row, which any write changes. */
  const storedRows = async () =>
    db
      .select({ gap: alertSheetOutcomes.shownGap, version: sql<string>`xmin::text` })
      .from(alertSheetOutcomes)
      .orderBy(asc(alertSheetOutcomes.id));

  /** The gap that each outcome stores. */
  async function storedGaps() {
    const rows = await storedRows();
    return rows.map((row) => row.gap);
  }

  /** The entries of the later changes, in order, each as [sheet, event, detail]. */
  async function changes() {
    const rows = await db
      .select()
      .from(alertSheetUpdates)
      .where(eq(alertSheetUpdates.kind, 'outcome_value_changed'))
      .orderBy(asc(alertSheetUpdates.id));
    return rows.map((row) => [row.alertSheetId, row.playerEventId, row.detail]);
  }

  /** Runs `prepare` before each transaction opens, after what the function read outside it. */
  function beforeEachTransaction(prepare: () => unknown) {
    const transaction = db.transaction.bind(db);
    return vi.spyOn(db, 'transaction').mockImplementation(async (callback, config) => {
      await prepare();
      return transaction(callback, config);
    });
  }

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    await insertEventType(db);
    await insertPlayer(db, { source: 'p01', overrides: { id: LOW_ID } });
    await insertPlayer(db, { source: 'p02', overrides: { id: HIGH_ID } });
    await insertLeagueSeason(db, '2024-25');
    const rows = await db.select({ id: games.id }).from(games).orderBy(asc(games.id));
    gameIds = rows.map((row) => row.id);
    return database.close;
  }, DATABASE_TEST_TIMEOUT_MS);

  it('stores each sheet with a change in a transaction of its own, in ascending identifier, which locks its player, the sheet, then its outcomes before it writes', async () => {
    const first = await closedSheet(HIGH_ID);
    const second = await closedSheet(LOW_ID);
    // The outcomes of the second sheet are written first, so that no natural order passes for ascending.
    await outcomeOn(second, await caseOf(LOW_ID, 0.75));
    await outcomeOn(first, await caseOf(HIGH_ID, 0.9));
    await sheetWith(LOW_ID, STORED_GAP);
    const transactions: Statement[][] = [];
    const transaction = db.transaction.bind(db);
    vi.spyOn(db, 'transaction').mockImplementation(async (callback, config) =>
      transaction(async (tx) => {
        const statements: Statement[] = [];
        transactions.push(statements);
        recordStatements(tx, statements);
        return callback(tx);
      }, config),
    );

    await recordOutcomeChange(db);

    const writes = [['update "alert_sheet_outcomes"'], ['insert into "alert_sheet_updates"']];
    expect(transactions.map((statements) => locksAndWrites(statements))).toStrictEqual([
      [
        [PLAYER_LOCK, HIGH_ID],
        [SHEET_LOCK, first.sheetId],
        [OUTCOMES_LOCK, first.sheetId],
        ...writes,
      ],
      [
        [PLAYER_LOCK, LOW_ID],
        [SHEET_LOCK, second.sheetId],
        [OUTCOMES_LOCK, second.sheetId],
        ...writes,
      ],
    ]);
  });

  it('opens no transaction when no value differs', async () => {
    await sheetWith(LOW_ID, STORED_GAP);
    const transaction = vi.spyOn(db, 'transaction');

    await recordOutcomeChange(db);

    expect(transaction).toHaveBeenCalledTimes(0);
  });

  it('[CL-ALE-12] stores the values read under the locks when the case changes again after the first read', async () => {
    const { sheetId, caseId, eventId } = await sheetWith(LOW_ID, 0.75);
    beforeEachTransaction(async () =>
      db.update(cases).set({ normalizedGap: 0.9 }).where(eq(cases.id, caseId)),
    );

    await recordOutcomeChange(db);

    expect(await storedGaps()).toStrictEqual([0.9]);
    expect(await changes()).toStrictEqual([[sheetId, eventId, GAP_WAS]]);
  });

  it('writes nothing when the outcome is brought up to date after the first read', async () => {
    await sheetWith(LOW_ID, 0.75);
    let updated: unknown;
    const transaction = beforeEachTransaction(async () => {
      await db
        .update(alertSheetOutcomes)
        .set({ shownGap: 0.75 })
        .where(sql`true`);
      updated = await storedRows();
    });

    await recordOutcomeChange(db);

    expect(transaction).toHaveBeenCalledOnce();
    expect(await storedRows()).toStrictEqual(updated);
    expect(await changes()).toStrictEqual([]);
  });

  it('stores the other sheets when one is deleted after the first read', async () => {
    const deleted = await sheetWith(LOW_ID, 0.75);
    const kept = await sheetWith(HIGH_ID, 0.9);
    beforeEachTransaction(async () =>
      db.delete(alertSheets).where(eq(alertSheets.id, deleted.sheetId)),
    );

    await expect(recordOutcomeChange(db)).resolves.toBeUndefined();

    expect(await storedGaps()).toStrictEqual([0.9]);
    expect(await changes()).toStrictEqual([[kept.sheetId, kept.eventId, GAP_WAS]]);
  });

  it('[CL-ALE-12] dates every entry of a run at the instant at which the run began', async () => {
    await sheetWith(LOW_ID, 0.75);
    await sheetWith(HIGH_ID, 0.9);
    const clock = fixedClock(RUN_AT);
    onTestFinished(installFakeClock(clock));
    beforeEachTransaction(() => {
      clock.advance(MINUTE_MS);
    });

    await recordOutcomeChange(db);

    const entries = await db
      .select({ at: alertSheetUpdates.occurredAt })
      .from(alertSheetUpdates)
      .where(eq(alertSheetUpdates.kind, 'outcome_value_changed'));
    expect(entries).toStrictEqual([{ at: new Date(RUN_AT) }, { at: new Date(RUN_AT) }]);
  });

  it('[CL-ALE-12] stores the live gap on an outcome that the sheet does not show, and logs nothing', async () => {
    const sheet = await closedSheet(LOW_ID);
    const caseId = await caseOf(LOW_ID, STORED_GAP);
    await outcomeOn(sheet, caseId);
    await outcomeOn(sheet, caseId, 0.3);

    await recordOutcomeChange(db);

    expect(await storedGaps()).toStrictEqual([STORED_GAP, STORED_GAP]);
    expect(await changes()).toStrictEqual([]);
  });

  it('[CL-ALE-12] keeps the sheets stored before a failure, and stores and logs the rest once at the next run', async () => {
    const first = await sheetWith(LOW_ID, 0.75);
    const second = await sheetWith(HIGH_ID, 0.9);
    const dropped = new Error('Connection terminated unexpectedly');
    const transaction = db.transaction.bind(db);
    let opened = 0;
    // The statements of the second transaction run and it then fails, as a failed commit would.
    const failing = vi.spyOn(db, 'transaction').mockImplementation(async (callback, config) =>
      transaction(async (tx) => {
        const answer = await callback(tx);
        opened += 1;
        if (opened === 2) {
          throw dropped;
        }
        return answer;
      }, config),
    );

    await expect(recordOutcomeChange(db)).rejects.toBe(dropped);

    const afterFailure = await storedRows();
    expect(afterFailure.map((row) => row.gap)).toStrictEqual([0.75, STORED_GAP]);
    expect(await changes()).toStrictEqual([[first.sheetId, first.eventId, GAP_WAS]]);

    failing.mockRestore();
    await recordOutcomeChange(db);

    const [firstRow, secondRow] = await storedRows();
    expect([firstRow, secondRow?.gap]).toStrictEqual([afterFailure[0], 0.9]);
    expect(await changes()).toStrictEqual([
      [first.sheetId, first.eventId, GAP_WAS],
      [second.sheetId, second.eventId, GAP_WAS],
    ]);
  });
});
