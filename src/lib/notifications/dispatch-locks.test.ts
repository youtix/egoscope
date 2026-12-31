import assert from 'node:assert/strict';

import { asc, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { alertSheets, alertSheetSections, createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertAwaitingCase,
  insertDetectedTrackedCase,
  insertEventType,
  insertPlayer,
  insertRequest,
  insertSheetSection,
  insertSheetUpdate,
  insertTrackedGameResult,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { lockSubjects } from './dispatch-locks';

import type { Database, Transaction } from '@/lib/db';
import type { PendingFact } from '@/lib/outbox';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 12));
// Two followed players, the lower identifier and the higher one.
const LOW = '10000000-0000-4000-8000-000000000001';
const HIGH = '90000000-0000-4000-8000-000000000002';
// An identifier that no row of any table has.
const GONE = 9999;
const NO_SUBJECT = {
  backtestRequestId: null,
  deadlineGameId: null,
  playerEventId: null,
  eventTypeId: null,
  incidentId: null,
  lot2SubjectId: null,
} as const;

/** A pending fact of `kind`, recorded at AT, about `subject`. */
const factOf = (kind: PendingFact['kind'], subject: Partial<PendingFact>): PendingFact => ({
  id: 1,
  kind,
  ...NO_SUBJECT,
  passId: null,
  createdAt: AT,
  ...subject,
});

/** A statement that the database received, its text and its parameters kept apart. */
type Statement = Readonly<{ query: string; params: readonly unknown[] }>;

/**
 * Notes in `statements`, in order, the text and parameters of every statement that `session`
 * sends from now on, as the query logger of its session receives them.
 */
function recordStatements(session: Database | Transaction, statements: Statement[]): void {
  Object.assign(session._.session, {
    logger: {
      logQuery: (query: string, params: readonly unknown[]) => {
        statements.push({ query, params });
      },
    },
  });
}

const placeholders = (count: number) =>
  Array.from({ length: count }, (_, index) => `$${String(index + 1)}`).join(', ');
const playerLock = (count: number) =>
  `select "id" from "followed_players" where "followed_players"."id" in (${placeholders(count)}) order by "followed_players"."id" asc for share`;
const sheetLock = (count: number) =>
  `select "alert_sheet_sections"."id" from "alert_sheets" inner join "alert_sheet_sections" on "alert_sheet_sections"."alert_sheet_id" = "alert_sheets"."id" where "alert_sheets"."id" in (${placeholders(count)}) order by "alert_sheets"."id" asc, "alert_sheet_sections"."id" asc for update`;

/** The five kinds of fact about a player, each with the column and the table of its subject. */
const KINDS = [
  {
    kind: 'backtest_request_to_do',
    column: 'backtestRequestId',
    subject: 'request',
    table: 'backtest_requests',
    holdsSheet: false,
  },
  {
    kind: 'backtest_request_deadline_changed',
    column: 'backtestRequestId',
    subject: 'request',
    table: 'backtest_requests',
    holdsSheet: false,
  },
  {
    kind: 'alert_sheet_produced',
    column: 'lot2SubjectId',
    subject: 'sheet',
    table: 'alert_sheets',
    holdsSheet: true,
  },
  {
    kind: 'alert_sheet_updated',
    column: 'lot2SubjectId',
    subject: 'update',
    table: 'alert_sheet_updates',
    holdsSheet: true,
  },
  {
    kind: 'tracked_result_ready',
    column: 'lot2SubjectId',
    subject: 'result',
    table: 'tracked_game_results',
    holdsSheet: false,
  },
] as const;

describe('the locks of the intake', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    onTestFinished(installFakeClock(fixedClock(AT)));
    await insertEventType(db);
    await insertPlayer(db, { overrides: { id: LOW } });
    await insertPlayer(db, { source: 'p02', overrides: { id: HIGH } });
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The statements that `lockSubjects` sends for `facts`, in a transaction of their own. */
  async function statementsFor(facts: readonly PendingFact[]): Promise<readonly Statement[]> {
    const statements: Statement[] = [];
    await db.transaction(async (tx) => {
      recordStatements(tx, statements);
      await lockSubjects(tx, facts);
    });
    return statements;
  }

  /** A request, a sheet of one section with an update, and a tracked result of the player. */
  async function subjectsOfPlayer(playerId: string) {
    const request = await insertRequest(db, { playerId });
    const sheet = await insertAlertSheet(db, { playerId });
    await insertSheetSection(db, { alertSheetId: sheet.id });
    const update = await insertSheetUpdate(db, { alertSheetId: sheet.id });
    const tracked = await insertDetectedTrackedCase(db, { playerId });
    const result = await insertTrackedGameResult(db, { trackedCaseId: tracked.id });
    return {
      request: request.id,
      sheet: sheet.id,
      update: update.id,
      trackedCase: tracked.id,
      case: tracked.caseId,
      result: result.id,
    };
  }

  /**
   * The subjects of the LOW player, written after other rows of the HIGH player, so that no two
   * identifiers that the reads join are equal: of an update and its sheet, of a result, its
   * tracked case and its case.
   */
  async function subjectsAfterOthers() {
    const other = await subjectsOfPlayer(HIGH);
    await insertSheetUpdate(db, { alertSheetId: other.sheet });
    await insertTrackedGameResult(db, { trackedCaseId: other.trackedCase });
    await insertAwaitingCase(db, { playerId: HIGH });
    await insertAwaitingCase(db, { playerId: HIGH });
    const own = await subjectsOfPlayer(LOW);
    expect(own.update).not.toBe(own.sheet);
    expect(new Set([own.result, own.trackedCase, own.case]).size).toBe(3);
    return own;
  }

  it('locks the players of every kind of fact for share, each once, then their sheets, in one statement each, a second fact of a kind adding none', async () => {
    const low = await subjectsOfPlayer(LOW);
    const high = await subjectsOfPlayer(HIGH);
    const facts = [
      factOf('backtest_request_to_do', { backtestRequestId: high.request }),
      factOf('backtest_request_deadline_changed', { backtestRequestId: low.request }),
      factOf('alert_sheet_produced', { lot2SubjectId: high.sheet }),
      factOf('alert_sheet_updated', { lot2SubjectId: low.update }),
      factOf('tracked_result_ready', { lot2SubjectId: high.result }),
    ];

    const statements = await statementsFor(facts);
    const locks = statements.filter(({ query }) => / for (?:update|share)/u.test(query));
    // One read for the requests, one for each of the three other subjects, then the two locks.
    expect(statements).toHaveLength(6);
    expect(statements.slice(4)).toStrictEqual(locks);
    expect(locks.map(({ query }) => query)).toStrictEqual([playerLock(2), sheetLock(2)]);
    expect(locks.map(({ params }) => new Set(params))).toStrictEqual([
      new Set([LOW, HIGH]),
      new Set([low.sheet, high.sheet]),
    ]);
    const second = factOf('backtest_request_to_do', { backtestRequestId: low.request });
    expect(await statementsFor([...facts, second])).toHaveLength(6);
  });

  it.each(KINDS)(
    'locks for a $kind fact alone the player of its subject, and its sheet if it has one',
    async ({ kind, column, subject, table, holdsSheet }) => {
      const own = await subjectsAfterOthers();

      const [read, ...locks] = await statementsFor([factOf(kind, { [column]: own[subject] })]);
      expect(read?.query).toContain(`from "${table}"`);
      expect(read?.params).toStrictEqual([own[subject]]);
      const sheets = holdsSheet ? [{ query: sheetLock(1), params: [own.sheet] }] : [];
      expect(locks).toStrictEqual([{ query: playerLock(1), params: [LOW] }, ...sheets]);
    },
  );

  it('sends no statement for an incident nor for a proposal of a type', async () => {
    const statements = await statementsFor([
      factOf('incident_opened', { incidentId: GONE }),
      factOf('incident_closed', { incidentId: GONE }),
      factOf('type_proposal_new', { eventTypeId: 'media-storm' }),
    ]);
    expect(statements).toStrictEqual([]);
  });

  it.each(KINDS)('sends no statement for a $kind fact that names no subject', async ({ kind }) => {
    expect(await statementsFor([factOf(kind, {})])).toStrictEqual([]);
  });

  it.each(KINDS)(
    'only reads for a $kind fact whose subject is gone, and locks nothing',
    async ({ kind, column, table }) => {
      const [read, ...locks] = await statementsFor([factOf(kind, { [column]: GONE })]);
      expect(read?.query).toContain(`from "${table}"`);
      expect(read?.params).toStrictEqual([GONE]);
      expect(locks).toStrictEqual([]);
    },
  );

  it('holds the row of a sheet and of each of its sections, and no row of another sheet', async () => {
    await insertEventType(db, { id: 'trade-request', name: 'Trade request' });
    const own = await insertAlertSheet(db, { playerId: LOW });
    const first = await insertSheetSection(db, { alertSheetId: own.id });
    const second = await insertSheetSection(db, {
      alertSheetId: own.id,
      overrides: { kind: 'later_event', eventTypeId: 'trade-request' },
    });
    const other = await insertAlertSheet(db, { playerId: HIGH });
    const unrelated = await insertSheetSection(db, { alertSheetId: other.id });
    const held = sql<boolean>`xmax::text::bigint = txid_current()`;

    const rows = await db.transaction(async (tx) => {
      await lockSubjects(tx, [factOf('alert_sheet_produced', { lot2SubjectId: own.id })]);
      const sheets = await tx
        .select({ id: alertSheets.id, held })
        .from(alertSheets)
        .orderBy(asc(alertSheets.id));
      const sections = await tx
        .select({ id: alertSheetSections.id, held })
        .from(alertSheetSections)
        .orderBy(asc(alertSheetSections.id));
      return { sheets, sections };
    });
    assert.ok(own.id < other.id);
    expect(rows).toStrictEqual({
      sheets: [
        { id: own.id, held: true },
        { id: other.id, held: false },
      ],
      sections: [
        { id: first.id, held: true },
        { id: second.id, held: true },
        { id: unrelated.id, held: false },
      ],
    });
  });
});
