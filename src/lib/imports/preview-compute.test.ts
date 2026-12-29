import { count, getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import * as schema from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { check } from './preview';
import { computePreview, firstErrorOf } from './preview-compute';

import type { CheckInput, CheckRefusal, ComputedPreview } from './preview-compute';
import type { CheckDecisions } from './preview-content';
import type { Database, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';

const START = toEpochMs(Date.UTC(2026, 11, 1, 9));
const DISPUTE = 'public-dispute';
// A validated type that the request does not ask, whose events are ignored.
const RUMOR = 'trade-rumor';
const PERIOD_START = '2020-10-01';
const PERIOD_END = '2021-06-30';
// The days of the result's events, each beyond the correspondence window of the others.
const ADDED_DAY = '2020-11-02';
const DECLINED_DAY = '2020-11-09';
const IGNORED_DAY = '2020-11-16';
// The days of the events saved by an earlier import: two in the period, one before it.
const SAVED_DAYS = ['2020-12-01', '2021-01-05'];
const OUTSIDE_DAY = '2020-09-30';
const UNREADABLE = 'No result here.';
// The keys of format 1.0 that object literals cannot spell.
const FORMAT_VERSION = 'format_version';
const REQUEST_REFERENCE = 'request_reference';
const COVERED_TYPES = 'covered_types';
const COVERED_PERIOD = 'covered_period';
const EVENT_TYPE = 'event_type';
const PUBLIC_DATE = 'public_date';
const PUBLICATION_DATE = 'publication_date';
const UNVERIFIED_LEADS = 'unverified_leads';
// Every table of the database, whichever module owns it.
const EXPORTS: readonly unknown[] = Object.values(schema);
const TABLES = EXPORTS.filter((value): value is PgTable => is(value, PgTable));

const NO_DECISION: CheckDecisions = {
  mode: undefined,
  splitChoices: [],
  answers: [],
  declined: [],
  verdicts: [],
};

type Computed = Result<ComputedPreview, CheckRefusal>;

/** An event of a result, of the type `typeId`, dated `on`, its one source published that day. */
const eventOf = (typeId: string, on: string): unknown => ({
  [EVENT_TYPE]: typeId,
  [PUBLIC_DATE]: on,
  description: 'The press covers the player for two days.',
  sources: [{ url: `https://news.example.com/${typeId}/${on}`, [PUBLICATION_DATE]: on }],
  confidence: 'high',
});

/** Notes in `statements` the text of every statement that `tx` sends from now on. */
function recordStatements(tx: Transaction, statements: string[]): void {
  Object.assign(tx._.session, {
    logger: {
      logQuery: (query: string) => {
        statements.push(query);
      },
    },
  });
}

/** What was computed of a result that is not refused, or the test fails. */
function computedOf(computed: Computed): ComputedPreview {
  if (!computed.ok) {
    throw new Error(`The result is refused: ${JSON.stringify(computed.error)}`);
  }
  return computed.value;
}

describe('the first blocking error of a refused result', () => {
  it('[CL-IMP-33] is the first of the list, and its absence a bug', () => {
    expect(
      firstErrorOf({ errors: [{ kind: 'no_result_found' }, { kind: 'player_not_found' }] }),
    ).toStrictEqual({ kind: 'no_result_found' });
    expect(() => firstErrorOf({ errors: [] })).toThrow(
      'A result refused whole has a blocking error.',
    );
  });
});

describe('the computation of a preview', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let requestId: number;
  let text: string;
  let savedIds: number[];

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(START));
    await insertEventType(db);
    await insertEventType(db, { id: DISPUTE, name: 'Public dispute' });
    await insertEventType(db, { id: RUMOR, name: 'Trade rumor' });
    const player = await insertPlayer(db);
    const earlier = await insertRequest(db, { playerId: player.id });
    const { id: originImportId } = await insertImport(db, { request: earlier });
    savedIds = [];
    for (const referenceDateOn of [...SAVED_DAYS, OUTSIDE_DAY]) {
      const { id } = await insertHistoricalEvent(db, {
        playerId: player.id,
        originImportId,
        overrides: { referenceDateOn },
      });
      savedIds.push(id);
    }
    const period = { startOn: PERIOD_START, endOn: PERIOD_END };
    const request = await insertRequest(db, {
      playerId: player.id,
      types: [
        { eventTypeId: MEDIA_STORM, ...period },
        { eventTypeId: DISPUTE, ...period },
      ],
    });
    requestId = request.id;
    text = JSON.stringify({
      format: 'egoscope-backtest',
      [FORMAT_VERSION]: '1.0',
      [REQUEST_REFERENCE]: request.reference,
      player: { id: player.id, name: player.displayName },
      [COVERED_TYPES]: [MEDIA_STORM],
      [COVERED_PERIOD]: { start: PERIOD_START, end: PERIOD_END },
      events: [
        eventOf(MEDIA_STORM, ADDED_DAY),
        eventOf(MEDIA_STORM, DECLINED_DAY),
        eventOf(RUMOR, IGNORED_DAY),
      ],
      [UNVERIFIED_LEADS]: [],
      limitations: [],
    });
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** What `check` and `computePreview` take for the result, with these decisions. */
  const inputOf = (decisions: Partial<CheckDecisions> = {}): CheckInput => ({
    requestId,
    text,
    decisions: { ...NO_DECISION, ...decisions },
  });

  /** Computes the preview inside a transaction, as a save does. */
  const inTransaction = async (input: CheckInput): Promise<Computed> =>
    db.transaction(async (tx) => computePreview(tx, input));

  /** How many rows each table holds. */
  async function rowCounts(): Promise<Readonly<Record<string, number>>> {
    const counted = [];
    for (const table of TABLES) {
      const [row] = await db.select({ total: count() }).from(table);
      counted.push([getTableName(table), row?.total ?? 0] as const);
    }
    return Object.fromEntries(counted);
  }

  it('[IMP-03] gives in a transaction the very preview of the check, digest included, for the same text and decisions', async () => {
    const input = inputOf({
      mode: 'replacement',
      declined: [2],
      verdicts: [{ position: 1, sourcePosition: 1, verdict: 'consistent' }],
    });
    const checked = await check(db, input);

    const { preview } = computedOf(await inTransaction(input));

    expect(preview).toMatchObject({
      mode: 'replacement',
      tally: { added: 1, notRecorded: 1, ignored: 1 },
      spotCheck: { verdicts: input.decisions.verdicts },
    });
    expect(checked).toStrictEqual({ ok: true, value: preview });
  });

  it('[IMP-29] [CL-IMP-20] gives the identifiers that a replacement deletes, and none in addition over the same saved events', async () => {
    const replacing = computedOf(await inTransaction(inputOf({ mode: 'replacement' })));
    const adding = computedOf(await inTransaction(inputOf()));

    expect(replacing.replacement).toStrictEqual({
      types: [
        {
          eventTypeId: MEDIA_STORM,
          playerEventIds: savedIds.slice(0, SAVED_DAYS.length),
          correctedCount: 0,
        },
      ],
      deletedCount: SAVED_DAYS.length,
      correctedCount: 0,
    });
    expect(adding.preview.mode).toBe('addition');
    expect(adding.replacement).toBeNull();
  });

  it('[IMP-31] gives the result as read, an ignored event with its type and date as written, and the types requested', async () => {
    const { preview, result, requestedIds } = computedOf(await inTransaction(inputOf()));

    expect(preview.events[2]).toStrictEqual({
      position: 3,
      outcome: 'ignored',
      reason: 'type_not_requested',
    });
    expect(result.events).toHaveLength(3);
    expect(result.events[2]).toMatchObject({
      eventType: RUMOR,
      publicDate: { ok: true, text: IGNORED_DAY },
    });
    expect(new Set(requestedIds)).toStrictEqual(new Set([MEDIA_STORM, DISPUTE]));
  });

  it('[IMP-03] only reads, in the transaction it is given', async () => {
    const statements: string[] = [];

    await db.transaction(async (tx) => {
      recordStatements(tx, statements);
      await computePreview(tx, inputOf({ mode: 'replacement' }));
    });

    expect(statements).not.toHaveLength(0);
    expect(statements.filter((statement) => !statement.startsWith('select '))).toStrictEqual([]);
  });

  it('[IMP-03] gives the refusal of a result refused whole and writes no row, the journal’s included', async () => {
    const before = await rowCounts();

    expect(await inTransaction({ ...inputOf(), text: UNREADABLE })).toStrictEqual({
      ok: false,
      error: {
        kind: 'result_refused',
        errors: [{ kind: 'no_result_found' }],
        resultWarnings: [],
        offer: null,
        recovery: undefined,
      },
    });
    expect(await rowCounts()).toStrictEqual(before);
  });

  it('[IMP-07] [IMP-03] refuses an unknown request and writes no row', async () => {
    const before = await rowCounts();

    expect(await inTransaction({ ...inputOf(), requestId: requestId + 100 })).toStrictEqual({
      ok: false,
      error: { kind: 'request_not_found' },
    });
    expect(await rowCounts()).toStrictEqual(before);
  });
});
