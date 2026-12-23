import { count, eq, getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  backtestRequests,
  createTestDatabase,
  eventCorrections,
  eventTypes,
  journalEntries,
} from '@/lib/db';
import * as schema from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
  insertWithdrawalFingerprint,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { check } from './preview';

import type { CheckRefusal } from './preview';
import type { CheckDecisions, Preview } from './preview-content';
import type { Database } from '@/lib/db';
import type { Result } from '@/lib/result';

const START = toEpochMs(Date.UTC(2026, 11, 1, 9));
const CANCELED_AT = Date.UTC(2026, 10, 25, 10);
// A check of the same text a year later, as a save may come long after its preview.
const A_YEAR_LATER = toEpochMs(Date.UTC(2027, 11, 1, 9));
const A = leaguePlayerId('p01');
const B = leaguePlayerId('p04');
const DISPUTE = 'public-dispute';
// A type that the dispute type is split into.
const ON_COURT = 'dispute-on-court';
// The period that the requests ask and the results declare covered.
const PERIOD_START = '2020-10-01';
const PERIOD_END = '2021-06-30';
// A day inside it, of the events saved by an earlier import.
const SAVED_DAY = '2020-12-01';
// The days of the result's events, a week apart, beyond any correspondence window.
const DAYS = ['2020-11-02', '2020-11-09', '2020-11-16', '2020-11-23', '2020-11-30'];
// The default of `imports.maxPastedTextMegabytes`, in bytes, and the default draw.
const MAX_PASTED_BYTES = 2_000_000;
const DRAWN = 3;
// The default of `events.maxDescriptionLength`, which also caps the texts of a lead.
const MAX_TEXT = 200;
const TOO_LONG = MAX_TEXT + 1;
// A text without a result, of 18 characters, two of them two bytes long in UTF-8.
const UNREADABLE = 'Désolé, no result.';
const UNREADABLE_BYTES = 20;
// The 20 events saved in the coverage, 2 of them corrected by hand, of CA-IMP-16.
const SAVED_EVENTS = 20;
const CORRECTED = 2;
// The keys of format 1.0 that object literals cannot spell.
const FORMAT_VERSION = 'format_version';
const REQUEST_REFERENCE = 'request_reference';
const COVERED_TYPES = 'covered_types';
const COVERED_PERIOD = 'covered_period';
const EVENT_TYPE = 'event_type';
const PUBLIC_DATE = 'public_date';
const PUBLICATION_DATE = 'publication_date';
const INJURY_RETURN = 'injury_return';
const GAME_STAKES = 'game_stakes';
const UNVERIFIED_LEADS = 'unverified_leads';
const APPROXIMATE_PERIOD = 'approximate_period';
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

type Fact = Readonly<{ on: string; typeId?: string }>;
// One event of the media storm on each day.
const EVERY_DAY: readonly Fact[] = DAYS.map((on) => ({ on }));
type ResultHeader = Readonly<{
  reference: string | undefined;
  playerId: string | undefined;
  playerName: string | undefined;
}>;

/** A research result of format 1.0 with one event of each fact, its one source published that day. */
function resultText(header: ResultHeader, facts: readonly Fact[]): string {
  return JSON.stringify({
    format: 'egoscope-backtest',
    [FORMAT_VERSION]: '1.0',
    [REQUEST_REFERENCE]: header.reference,
    player: { id: header.playerId, name: header.playerName },
    [COVERED_TYPES]: [MEDIA_STORM],
    [COVERED_PERIOD]: { start: PERIOD_START, end: PERIOD_END },
    events: facts.map(({ on, typeId = MEDIA_STORM }) => ({
      [EVENT_TYPE]: typeId,
      [PUBLIC_DATE]: on,
      description: 'The press covers the player for two days.',
      sources: [
        {
          url: `https://news.example.com/${typeId}/${on}`,
          outlet: 'Courtside Daily',
          title: 'A day of wide coverage',
          [PUBLICATION_DATE]: on,
        },
      ],
      context: { [INJURY_RETURN]: 'no', [GAME_STAKES]: 'normal' },
      confidence: 'high',
    })),
    [UNVERIFIED_LEADS]: [],
    limitations: [],
  });
}

/** The preview of a check that gives one, or the test fails. */
function previewOf(checked: Result<Preview, CheckRefusal>): Preview {
  if (!checked.ok) {
    throw new Error(`The check refused the result: ${JSON.stringify(checked.error)}`);
  }
  return checked.value;
}

describe('the check of a pasted research result', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let nameOfA: string;
  let nameOfB: string;
  let requestId: number;
  let reference: string;
  let importId: number;
  let earlierId: number;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(START));
    await insertEventType(db);
    await insertEventType(db, { id: DISPUTE, name: 'Public dispute' });
    ({ displayName: nameOfA } = await insertPlayer(db));
    ({ displayName: nameOfB } = await insertPlayer(db, { source: 'p04' }));
    const earlier = await insertRequest(db, {
      playerId: B,
      overrides: { status: 'imported', importedAt: new Date(CANCELED_AT), createdOn: '2026-10-01' },
    });
    earlierId = earlier.id;
    ({ id: importId } = await insertImport(db, { request: earlier }));
    const request = await insertRequest(db, {
      playerId: B,
      types: [
        { eventTypeId: MEDIA_STORM, startOn: PERIOD_START, endOn: PERIOD_END },
        { eventTypeId: DISPUTE, startOn: PERIOD_START, endOn: PERIOD_END },
      ],
    });
    ({ id: requestId, reference } = request);
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The result of B's request with one event of each fact. */
  const ofB = (facts: readonly Fact[]): string =>
    resultText({ reference, playerId: B, playerName: nameOfB }, facts);

  const checked = async (
    text: string,
    decisions: Partial<CheckDecisions> = {},
  ): Promise<Result<Preview, CheckRefusal>> =>
    check(db, { requestId, text, decisions: { ...NO_DECISION, ...decisions } });

  /** Saves a historical event of B on `on`, of an earlier import, and gives its identifier. */
  async function saved(on: string, eventTypeId = MEDIA_STORM): Promise<number> {
    const { id } = await insertHistoricalEvent(db, {
      playerId: B,
      originImportId: importId,
      overrides: { eventTypeId, sheetEventTypeId: eventTypeId, referenceDateOn: on },
    });
    return id;
  }

  /** The journal entry of a refusal in B's request. */
  const refusalEntry = (refusal: string, sizeBytes: number): unknown => ({
    messageKey: 'import_refused',
    backtestRequestId: requestId,
    messageParams: { refusal, sizeBytes },
  });

  /** The journal entries of refused results, and how many entries the journal holds. */
  async function journal(): Promise<{ refused: readonly unknown[]; total: number }> {
    const refused = await db
      .select({
        messageKey: journalEntries.messageKey,
        backtestRequestId: journalEntries.backtestRequestId,
        messageParams: journalEntries.messageParams,
      })
      .from(journalEntries)
      .where(eq(journalEntries.messageKey, 'import_refused'));
    const [row] = await db.select({ total: count() }).from(journalEntries);
    return { refused, total: row?.total ?? 0 };
  }

  /** How many rows each table holds. */
  async function rowCounts(): Promise<Readonly<Record<string, number>>> {
    const counted = [];
    for (const table of TABLES) {
      const [row] = await db.select({ total: count() }).from(table);
      counted.push([getTableName(table), row?.total ?? 0] as const);
    }
    return Object.fromEntries(counted);
  }

  it('[CL-IMP-33] [CL-IMP-27] [IMP-02] [IMP-03] refuses a text just over the bound and journals its category and size, storing nothing else', async () => {
    const before = await journal();
    const tables = await rowCounts();
    const text = 'x'.repeat(MAX_PASTED_BYTES + 1);

    const refused = await checked(text);

    expect(refused).toMatchObject({ ok: false, error: { kind: 'result_refused', offer: null } });
    expect(await journal()).toStrictEqual({
      refused: [refusalEntry('text_too_large', MAX_PASTED_BYTES + 1)],
      total: before.total + 1,
    });
    expect(await rowCounts()).toStrictEqual({
      ...tables,
      [getTableName(journalEntries)]: before.total + 1,
    });
  });

  it('[CL-IMP-33] [IMP-03] stores nothing for a result that is not refused, whatever it holds and the owner decides', async () => {
    await saved(DAYS[0] ?? '');
    const before = await rowCounts();
    const text = ofB([...EVERY_DAY, { on: DAYS[1] ?? '', typeId: 'unknown-type' }]);

    const preview = previewOf(await checked(text, { mode: 'replacement', declined: [2] }));

    expect(preview.tally).toMatchObject({ added: 4, refused: 1, notRecorded: 1 });
    expect(await rowCounts()).toStrictEqual(before);
  });

  it('[CL-IMP-33] [IMP-04] journals an unreadable text by its first blocking error and its size in UTF-8 bytes', async () => {
    expect(await checked(UNREADABLE)).toMatchObject({
      ok: false,
      error: { kind: 'result_refused' },
    });
    // Neither its covered types nor its covered period can be read: two blocking errors.
    const twice = ofB([]).replace(MEDIA_STORM, 'unknown-type').replace(PERIOD_END, 'unknown');
    expect(await checked(twice)).toMatchObject({
      ok: false,
      error: { errors: [{ kind: 'covered_types_invalid' }, { kind: 'covered_period_invalid' }] },
    });
    const { refused } = await journal();
    expect(refused).toStrictEqual([
      refusalEntry('no_result_found', UNREADABLE_BYTES),
      refusalEntry('covered_types_invalid', Buffer.byteLength(twice)),
    ]);
  });

  it('[CA-IMP-03] [IMP-07] refuses in the request of B a result of the request of player A, offers to open it and journals the refusal', async () => {
    const requestOfA = await insertRequest(db, { playerId: A });
    const text = resultText({ reference: requestOfA.reference, playerId: A, playerName: nameOfA }, [
      { on: DAYS[0] ?? '' },
    ]);

    expect(await checked(text)).toStrictEqual({
      ok: false,
      error: {
        kind: 'result_refused',
        errors: [{ kind: 'other_request', resultPlayer: nameOfA, requestPlayer: nameOfB }],
        resultWarnings: [],
        offer: { kind: 'open_request', requestId: requestOfA.id, reference: requestOfA.reference },
        recovery: undefined,
      },
    });
    const { refused } = await journal();
    expect(refused).toStrictEqual([refusalEntry('other_request', Buffer.byteLength(text))]);
  });

  it('[CL-IMP-32] [IMP-07] asks to confirm the attachment of a result without its reference to the request of its player', async () => {
    const text = resultText({ reference: undefined, playerId: B, playerName: undefined }, [
      { on: DAYS[0] ?? '' },
    ]);

    const preview = previewOf(await checked(text));

    expect(preview.attachment).toMatchObject({
      isFormerIdentifier: false,
      otherRequests: [{ id: earlierId }],
    });
    expect(preview.confirmations).toStrictEqual(['attachment']);
  });

  it('[IMP-28] [IMP-22] gives a first import to a player without historical events in the coverage', async () => {
    await saved('2019-05-01');

    const preview = previewOf(await checked(ofB(EVERY_DAY), { mode: 'replacement' }));

    expect(preview).toMatchObject({
      request: { id: requestId, reference, status: 'to_do', player: { id: B } },
      cancellation: null,
      formatVersion: '1.0',
      mode: 'first_import',
      offeredModes: ['first_import'],
      replacement: null,
      noNewEvent: false,
      confirmations: [],
    });
    expect(preview.coverage.retainedPeriods).toStrictEqual([
      { eventTypeId: MEDIA_STORM, startOn: PERIOD_START, endOn: PERIOD_END },
    ]);
    expect(preview.tally).toMatchObject({ added: 5, duplicates: 0 });
    expect(preview.distribution).toStrictEqual([
      {
        eventTypeId: MEDIA_STORM,
        seasons: [],
        toConfirm: [{ candidates: ['2019-20', '2020-21'], count: 5 }],
      },
    ]);
    const empty = previewOf(await checked(ofB([])));
    expect(empty).toMatchObject({ mode: 'first_import', noNewEvent: false });
  });

  it('[IMP-28] [IMP-25] offers addition by default and replacement over saved events, and announces no new event for the same result pasted again', async () => {
    for (const on of DAYS) {
      await saved(on);
    }
    const text = ofB(EVERY_DAY);

    const preview = previewOf(await checked(text));

    expect(preview).toMatchObject({
      mode: 'addition',
      offeredModes: ['addition', 'replacement'],
      replacement: null,
      noNewEvent: true,
      tally: { added: 0, duplicates: 5 },
      confirmations: [],
    });
    const replacing = await checked(ofB([]), { mode: 'replacement' });

    // The covered type has its row of the distribution, without any event to add (BKT-28).
    expect(previewOf(replacing)).toMatchObject({
      mode: 'replacement',
      noNewEvent: false,
      tally: { added: 0 },
      distribution: [{ eventTypeId: MEDIA_STORM, seasons: [], toConfirm: [] }],
    });
    const adding = await checked(ofB([{ on: '2021-03-01' }]));

    expect(previewOf(adding)).toMatchObject({ mode: 'addition', noNewEvent: false });
  });

  it('[CA-IMP-16] [IMP-29] announces with a replacement the 20 deletions, 2 of them corrected, and asks its own confirmation', async () => {
    const ids = [];
    for (let at = 0; at < SAVED_EVENTS; at += 1) {
      ids.push(await saved(SAVED_DAY));
    }
    await db
      .insert(eventCorrections)
      .values(
        ids
          .slice(0, CORRECTED)
          .map((playerEventId) => ({ playerEventId, field: 'description' as const })),
      );

    const preview = previewOf(await checked(ofB([{ on: SAVED_DAY }]), { mode: 'replacement' }));

    expect(preview).toMatchObject({
      mode: 'replacement',
      replacement: { deletedCount: SAVED_EVENTS, correctedCount: CORRECTED },
      tally: { added: 1, duplicates: 0 },
      confirmations: ['replacement'],
    });
  });

  it('[IMP-23] draws the configured number of sources among the events to add, the same at each check of the text, an inconsistent verdict recommending to correct', async () => {
    const text = ofB(EVERY_DAY);
    const first = previewOf(await checked(text));
    const verdicts = first.spotCheck.sample
      .slice(0, 1)
      .map((drawn) => ({ ...drawn, verdict: 'inconsistent' as const }));

    const restoreClock = installFakeClock(fixedClock(A_YEAR_LATER));
    const second = previewOf(await checked(text, { verdicts }));
    restoreClock();

    expect(first.spotCheck).toMatchObject({
      verdicts: [],
      inconsistentPositions: [],
      recommendsCorrection: false,
    });
    expect(first.spotCheck.sample).toHaveLength(DRAWN);
    expect(first.spotCheck.sample).toStrictEqual([
      { position: 2, sourcePosition: 1 },
      { position: 3, sourcePosition: 1 },
      { position: 5, sourcePosition: 1 },
    ]);
    expect(second.spotCheck).toStrictEqual({
      sample: first.spotCheck.sample,
      verdicts,
      inconsistentPositions: verdicts.map(({ position }) => position),
      recommendsCorrection: true,
    });
    expect(second.textDigest).toBe(first.textDigest);
  });

  it('[IMP-08] [CL-BKT-20] [IMP-03] gives a canceled request its cancellation and its confirmation, names the request that stays to do, and changes the digest', async () => {
    const text = ofB([{ on: DAYS[0] ?? '' }]);
    const toDo = previewOf(await checked(text));
    expect(previewOf(await checked(text)).digest).toBe(toDo.digest);
    await db
      .update(backtestRequests)
      .set({
        status: 'canceled',
        canceledAt: new Date(CANCELED_AT),
        cancellationReasonCode: 'player_withdrawn',
      })
      .where(eq(backtestRequests.id, requestId));
    const other = await insertRequest(db, { playerId: B });

    const canceled = previewOf(await checked(text));

    expect(canceled).toMatchObject({
      request: { status: 'canceled' },
      cancellation: { at: CANCELED_AT, reasonCode: 'player_withdrawn', reasonText: null },
      confirmations: ['canceled_request'],
    });
    expect(canceled.resultWarnings).toContainEqual({
      kind: 'other_request_to_do',
      reference: other.reference,
    });
    expect(canceled.digest).not.toBe(toDo.digest);
  });

  it("[IMP-24] [IMP-03] asks to confirm a save without the refused events, and changes the digest with the owner's decisions", async () => {
    const original = await saved(DAYS[0] ?? '', DISPUTE);
    const text = ofB([{ on: DAYS[0] ?? '' }, { on: DAYS[1] ?? '', typeId: 'unknown-type' }]);
    const unanswered = previewOf(await checked(text));

    const answered = previewOf(
      await checked(text, {
        answers: [{ position: 1, playerEventId: original, answer: 'same_fact' }],
      }),
    );

    expect(unanswered.tally).toMatchObject({ refused: 1, awaitingAnswers: 1 });
    expect(unanswered.confirmations).toStrictEqual(['partial_import']);
    expect(answered.tally).toMatchObject({ refused: 1, duplicates: 1, awaitingAnswers: 0 });
    expect(answered.digest).not.toBe(unanswered.digest);
  });

  it('[IMP-03] [CL-IMP-28] changes the digest when an event to add comes to match a withdrawal fingerprint', async () => {
    const text = ofB([{ on: DAYS[0] ?? '' }]);
    const unflagged = previewOf(await checked(text));
    await insertWithdrawalFingerprint(db, {
      playerId: B,
      eventTypeId: MEDIA_STORM,
      reference: toIsoDate(DAYS[0] ?? ''),
    });

    const flagged = previewOf(await checked(text));

    expect(unflagged.tally.flagged).toBe(0);
    expect(flagged.tally.flagged).toBe(1);
    expect(flagged.events).toMatchObject([{ outcome: 'added', flagged: true }]);
    expect(flagged.textDigest).toBe(unflagged.textDigest);
    expect(flagged.digest).not.toBe(unflagged.digest);
  });

  it('[IMP-22] [IMP-15] [CL-IMP-18] gathers the warnings of the reading, the coverage, the tie and the leads, with the gaps, the leads and limitations and what a recovered cut says', async () => {
    const event = (on: string): unknown => ({
      [EVENT_TYPE]: MEDIA_STORM,
      [PUBLIC_DATE]: on,
      description: 'The press covers the player for two days.',
      sources: [{ url: `https://news.example.com/${on}`, [PUBLICATION_DATE]: on }],
      context: { [INJURY_RETURN]: 'no', [GAME_STAKES]: 'normal' },
      confidence: 'high',
    });
    const whole = JSON.stringify({
      format: 'egoscope-backtest',
      [FORMAT_VERSION]: '1.0',
      [REQUEST_REFERENCE]: reference,
      player: { id: B, name: 'Someone Else' },
      [COVERED_TYPES]: [MEDIA_STORM, 'trade-rumor'],
      [COVERED_PERIOD]: { start: '2020-09-01', end: PERIOD_END },
      notes: 'Not a key of the format.',
      [UNVERIFIED_LEADS]: [
        {
          [EVENT_TYPE]: MEDIA_STORM,
          [APPROXIMATE_PERIOD]: 'Early 2021',
          description: 'A dispute with a coach is rumored.',
          reason: 'No dated article found.',
        },
        { [EVENT_TYPE]: MEDIA_STORM, description: 'A lead without its reason.' },
        { [EVENT_TYPE]: MEDIA_STORM, description: 'x'.repeat(TOO_LONG), reason: 'None.' },
      ],
      limitations: ['One archive was closed.'],
      events: [event(DAYS[0] ?? ''), event(DAYS[1] ?? '')],
    });
    const text = whole.slice(0, whole.lastIndexOf('"confidence"'));
    // The third lead, longer than the maximum in force, is ignored (CL-IMP-26).
    const longLead = { kind: 'lead_ignored', detail: 3, length: TOO_LONG, maxLength: MAX_TEXT };

    const preview = previewOf(await checked(text));

    expect(preview.resultWarnings).toStrictEqual([
      { kind: 'unknown_fields', detail: 1 },
      { kind: 'declared_type_not_requested', detail: ['trade-rumor'] },
      { kind: 'covered_period_clamped' },
      { kind: 'player_name_differs' },
      { kind: 'lead_ignored', detail: 2 },
      longLead,
    ]);
    // The recovered cut retains no day after its last complete event (CL-IMP-18).
    expect(preview.coverage.coverageGaps).toStrictEqual([
      { eventTypeId: MEDIA_STORM, startOn: DAYS[0], endOn: PERIOD_END },
      { eventTypeId: DISPUTE, startOn: PERIOD_START, endOn: PERIOD_END },
    ]);
    expect(preview.leadsAndLimitations).toStrictEqual({
      leadCounts: { [MEDIA_STORM]: 1 },
      limitations: ['One archive was closed.'],
      warnings: [{ kind: 'lead_ignored', detail: 2 }, longLead],
    });
    expect(preview.recovery).toStrictEqual({
      truncationRecovered: true,
      recoveredEventCount: 1,
      retainedCoverageEmpty: false,
      eventsListComplete: false,
      lostLists: [],
    });
    expect(preview.tally).toMatchObject({ added: 1 });
  });

  it('[IMP-11] [TAX-30] records an event of a split type under the resulting type that the owner chose, and has another wait for its choice', async () => {
    await db
      .update(eventTypes)
      .set({ status: 'withdrawn', withdrawalReasonKind: 'split_into' })
      .where(eq(eventTypes.id, DISPUTE));
    await insertEventType(db, { id: ON_COURT, name: 'On court', splitFromTypeId: DISPUTE });
    const facts = [
      { on: DAYS[0] ?? '', typeId: DISPUTE },
      { on: DAYS[2] ?? '', typeId: DISPUTE },
    ];
    const splitChoices = [{ position: 2, choice: { typeId: ON_COURT } }];

    const preview = previewOf(await checked(ofB(facts), { splitChoices }));

    expect(preview.events).toMatchObject([
      { position: 1, outcome: 'awaiting_split_choice' },
      { position: 2, eventTypeId: ON_COURT },
    ]);
    expect(preview.tally).toMatchObject({ added: 1, awaitingSplitChoice: 1 });
  });

  it('[IMP-07] refuses an unknown request without journaling anything', async () => {
    const before = await journal();

    expect(
      await check(db, { requestId: requestId + 100, text: ofB([]), decisions: NO_DECISION }),
    ).toStrictEqual({
      ok: false,
      error: { kind: 'request_not_found' },
    });
    expect(await journal()).toStrictEqual(before);
  });
});
