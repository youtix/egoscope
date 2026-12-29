import { eq, getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { get, isProfiled } from '@/lib/backtests';
import { createTestDatabase } from '@/lib/db';
import * as schema from '@/lib/db';
import { saveDraft } from '@/lib/drafts';
import { eventsOfPlayer, matchesWithdrawalFingerprint, withdrawnEventCount } from '@/lib/events';
import { processRecalculationJobs } from '@/lib/sensitivity';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertDetectedEvent,
  insertEventSource,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
  insertWithdrawalFingerprint,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { addDays, fixedClock, installFakeClock, now, toEpochMs, toIsoDate } from '@/lib/time';
import emptyResult from '@data/fixtures/imports/save/empty.json';
import everyOutcome from '@data/fixtures/imports/save/every-outcome.json';

import { check } from './preview';
import { history, remainingRefusals } from './queries';
import { save } from './save';
import { followSave } from './save-follow-up';
import { lockAndJudge } from './save-judgment';

import type { CheckDecisions } from './preview-content';
import type * as saveJudgment from './save-judgment';
import type { SaveInput } from './save-judgment';
import type { SaveConfirmations } from './save-refusals';
import type { Database, Transaction } from '@/lib/db';
import type { FingerprintSubject } from '@/lib/events';
import type { RequestRow } from '@/lib/testing';
import type { FixedClock } from '@/lib/time';

// Both run for real: a test reads what the first was handed, and one acts after the second.
vi.mock(import('./save-follow-up'), { spy: true });
vi.mock(import('./save-judgment'), { spy: true });

const START = toEpochMs(Date.UTC(2026, 11, 1, 9));
const HOUR_MS = 3_600_000;
const SAVED_AT = toEpochMs(START + HOUR_MS);
const PLAYER = leaguePlayerId('p04');
const DISPUTE = 'public-dispute';
const PERIOD = { startOn: '2020-10-01', endOn: '2021-06-30' };
// What the coverage keeps of either result: the type and the period, under the prompt's sheet.
const COVERED = { eventTypeId: MEDIA_STORM, ...PERIOD, sheetVersionNumber: 1 };
// The days of the three events of `every-outcome.json` that a save can add, in their order.
const NEW_DAY = toIsoDate('2020-11-02');
const MATCHING_DAY = toIsoDate('2021-01-15');
const DISPUTE_DAY = toIsoDate('2021-03-02');
const ADDED_DAYS = [NEW_DAY, MATCHING_DAY, DISPUTE_DAY];
// The day and the link of the saved storm that the second of them matches.
const STORM_DAY = '2021-01-14';
const SAVED_LINK = 'https://saved.example/storm';
// The 20 events of CA-IMP-16, 2 of them corrected: a run of days that holds the matching day.
const REPLACED = 20;
const CORRECTED = 2;
const RUN_START = toIsoDate('2021-01-10');
// A day of the period and one before it, both far from every event of the result.
const DETECTED_AT = new Date(Date.UTC(2021, 4, 20, 8));
const OUTSIDE_DAY = '2020-09-10';
// The keys of format 1.0 that object literals cannot spell.
const REQUEST_REFERENCE = 'request_reference';
const COVERED_TYPES = 'covered_types';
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
const NOTHING_CONFIRMED: SaveConfirmations = {
  canceledRequest: false,
  attachment: false,
  replacement: null,
  refusedEvents: null,
  flaggedEvents: null,
};

/** The links of the event of `every-outcome.json` at `position`, in the order of its list. */
const linksOf = (position: number): readonly string[] =>
  everyOutcome.events[position - 1]?.sources.map(({ url }) => url) ?? [];

/** A media storm of the player on `reference`, as the withdrawal ledger sees it. */
const storm = (reference: FingerprintSubject['reference']): FingerprintSubject => ({
  playerId: PLAYER,
  eventTypeId: MEDIA_STORM,
  reference,
});

/** Calls `onWrite` with the table that each statement of `tx` writes, before it is sent. */
function watchWrites(tx: Transaction, onWrite: (table: string) => void): void {
  const logQuery = (query: string): void => {
    const [, table] = /^(?:insert into|update|delete from) "(\w+)"/u.exec(query) ?? [];
    if (table !== undefined) {
      onWrite(table);
    }
  };
  Object.assign(tx._.session, { logger: { logQuery } });
}

/** Fails at the first write of the table `faulty`. */
const failAt =
  (faulty: string) =>
  (table: string): void => {
    if (table === faulty) {
      throw new Error(`The write of ${faulty} fails.`);
    }
  };

describe('the save of a checked result', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let clock: FixedClock;
  let request: RequestRow;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    clock = fixedClock(START);
    const restoreClock = installFakeClock(clock);
    await insertEventType(db);
    await insertEventType(db, { id: DISPUTE, name: 'Public dispute' });
    await insertPlayer(db, { source: 'p04' });
    const types = [{ eventTypeId: MEDIA_STORM, ...PERIOD }];
    request = await insertRequest(db, { playerId: PLAYER, types });
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** An import of another request of the player, which covers nothing. */
  async function earlierImport(): Promise<number> {
    // Imported from the start, since a player has one request to do at most.
    const overrides = { status: 'imported', importedAt: new Date(START) } as const;
    const earlier = await insertRequest(db, { playerId: PLAYER, overrides });
    const { id } = await insertImport(db, { request: earlier, covered: [] });
    return id;
  }

  /** Records a historical event of the import `importId` on `on`, and gives its identifier. */
  async function recorded(
    importId: number,
    on: string,
    eventTypeId = MEDIA_STORM,
  ): Promise<number> {
    const { id } = await insertHistoricalEvent(db, {
      playerId: PLAYER,
      originImportId: importId,
      overrides: { eventTypeId, sheetEventTypeId: eventTypeId, referenceDateOn: on },
    });
    return id;
  }

  /** The save of `result`, pasted for the request and kept as its draft, with the digest of its check. */
  async function inputOf(
    result: object,
    decided: Partial<CheckDecisions> = {},
    confirmed: Partial<SaveConfirmations> = {},
  ): Promise<SaveInput> {
    const text = JSON.stringify({ ...result, [REQUEST_REFERENCE]: request.reference });
    const kept = await saveDraft(db, {
      target: { kind: 'research_result', requestId: request.id },
      text,
      updatedAt: now(),
      knownWithdrawnEventCount: null,
      originDevice: 'Phone',
    });
    const pasted = { requestId: request.id, text, decisions: { ...NO_DECISION, ...decided } };
    const checked = await check(db, pasted);
    if (!checked.ok || !kept.ok) {
      throw new Error(`The result is refused: ${JSON.stringify([checked, kept])}`);
    }
    const { digest: shownDigest } = checked.value;
    return { ...pasted, shownDigest, confirmations: { ...NOTHING_CONFIRMED, ...confirmed } };
  }

  /** Saves `input` in a transaction, `onWrite` hearing of each table before it is written. */
  const attempt = async (input: SaveInput, onWrite?: (table: string) => void) =>
    db.transaction(async (tx) => {
      watchWrites(tx, (table) => onWrite?.(table));
      return save(tx, input);
    });

  /** The answer of the save of `input`, which goes through. */
  async function saved(input: SaveInput, onWrite?: (table: string) => void) {
    const answer = await attempt(input, onWrite);
    if (!answer.ok) {
      throw new Error(`The save is refused: ${answer.error.kind}`);
    }
    return answer.value;
  }

  /** Every row of `tables`, every table of the database by default, whatever their order. */
  async function rowsOf(tables: readonly PgTable[] = TABLES) {
    const read = [];
    for (const table of tables) {
      const rows = await db.select().from(table);
      read.push([getTableName(table), new Set(rows.map((row) => JSON.stringify(row)))] as const);
    }
    return Object.fromEntries(read);
  }

  /** The request as it stands. */
  const requestNow = async () => get(db, request.id, now());

  /** Each historical event of the player: its identifier, its day, its sheet's version, its import, then each link with the import that brought it. */
  async function historical() {
    const all = await eventsOfPlayer(db, PLAYER);
    return all
      .filter((event) => event.origin === 'historical')
      .map(({ playerEventId, referenceDate, sheetVersionNumber, originImportId, sources }) => [
        playerEventId,
        referenceDate.on,
        sheetVersionNumber,
        originImportId,
        ...sources.map(({ url, addedByImportId }) => [url, addedByImportId]),
      ]);
  }

  /** The days of the historical events of the player, in the order recorded. */
  async function daysNow() {
    const kept = await historical();
    return kept.map(([, day]) => day);
  }

  it('[IMP-30] writes the import under the next number, its events, sources, outcomes, answer, coverage and request at one instant, then hands over what follows', async () => {
    const earlierId = await earlierImport();
    const stormId = await recorded(earlierId, STORM_DAY);
    await insertEventSource(db, {
      playerEventId: stormId,
      overrides: { url: SAVED_LINK, publicationDateOn: STORM_DAY, addedByImportId: earlierId },
    });
    const disputeId = await recorded(earlierId, DISPUTE_DAY, DISPUTE);
    // The sheet of the type changes once the prompt of the request is produced.
    await db.insert(schema.typeSheetVersions).values({
      eventTypeId: MEDIA_STORM,
      versionNumber: 2,
      kind: 'substantive_change',
      substantiveScope: 'narrows',
      content: {},
    });
    await db
      .update(schema.eventTypes)
      .set({ currentVersionNumber: 2 })
      .where(eq(schema.eventTypes.id, MEDIA_STORM));
    const answers = [{ position: 3, playerEventId: disputeId, answer: 'distinct_facts' }] as const;
    const input = await inputOf(everyOutcome, { answers }, { refusedEvents: 1 });
    clock.advance(HOUR_MS);
    const written: string[] = [];

    const answer = await saved(input, (table) => {
      written.push(table);
    });

    const { importId } = answer;
    expect(answer).toStrictEqual({ importId, importNumber: 2, notRecordedCount: 0 });
    const kept = await historical();
    const [firstId, secondId] = kept.slice(2).map(([id]) => id);
    const linked = (position: number) => linksOf(position).map((url) => [url, importId]);
    expect(kept).toStrictEqual([
      [stormId, STORM_DAY, 1, earlierId, [SAVED_LINK, earlierId], ...linked(2)],
      [disputeId, DISPUTE_DAY, 1, earlierId],
      [firstId, NEW_DAY, 1, importId, ...linked(1)],
      [secondId, DISPUTE_DAY, 1, importId, ...linked(3)],
    ]);
    expect({
      history: await history(db, PLAYER),
      refusals: await remainingRefusals(db, request.id),
      answers: await db.select().from(schema.importPossibleDuplicates),
      coverage: await db.select().from(schema.backtestCoveragePeriods),
      request: await requestNow(),
      drafts: await db.select().from(schema.drafts),
      journal: await db.select().from(schema.journalEntries),
    }).toMatchObject({
      history: [
        {
          importId,
          sequenceNumber: 2,
          importedAt: SAVED_AT,
          mode: 'addition',
          tally: { added: 2, duplicatesNotAdded: 1, sourcesAttached: 1, ignored: 1, refused: 1 },
        },
        { importId: earlierId },
      ],
      refusals: [{ position: 5, eventTypeAsRead: 'locker-room-quarrel', dateAsRead: '2021-04-06' }],
      answers: [
        {
          importId,
          resultPlayerEventId: secondId,
          existingPlayerEventId: disputeId,
          answer: 'distinct_facts',
        },
      ],
      coverage: [{ ...COVERED, importId, recordedAt: new Date(SAVED_AT) }],
      request: { status: 'imported', importedAt: SAVED_AT },
      drafts: [],
      journal: [{ messageKey: 'import_saved', importId, backtestRequestId: null, playerId: null }],
    });
    expect(vi.mocked(followSave).mock.lastCall?.[1]).toStrictEqual({
      requestId: request.id,
      playerId: PLAYER,
      importId,
      newEventDates: [NEW_DAY, DISPUTE_DAY].map((on) => ({ kind: 'date', on })),
      sourcesWritten: 4,
    });
    // What follows comes last: nothing is written after its three tables.
    expect(written.slice(-3)).toStrictEqual(['drafts', 'journal_entries', 'recalculation_jobs']);
  });

  it('[IMP-30] [IMP-25] keeps the answer that a possible duplicate is the same fact, its event not added, and the warnings of the events added', async () => {
    const disputeId = await recorded(await earlierImport(), DISPUTE_DAY, DISPUTE);
    const events = everyOutcome.events.map((event) => ({ ...event, confidence: undefined }));
    const answers = [{ position: 3, playerEventId: disputeId, answer: 'same_fact' }] as const;
    const input = await inputOf({ ...everyOutcome, events }, { answers }, { refusedEvents: 1 });

    const { importId } = await saved(input);

    expect(await daysNow()).toStrictEqual([DISPUTE_DAY, NEW_DAY, MATCHING_DAY]);
    const row = { importId, resultPlayerEventId: null, existingPlayerEventId: disputeId };
    expect(await db.select().from(schema.importPossibleDuplicates)).toMatchObject([
      { ...row, answer: 'same_fact' },
    ]);
    const warning = { importId, kind: 'confidence_defaulted' };
    expect(await db.select().from(schema.eventImportWarnings)).toMatchObject([warning, warning]);
  });

  it.each([
    'imports',
    'tally_exits',
    'events',
    'event_sources',
    'withdrawn_event_counter',
    'withdrawal_fingerprints',
    'import_event_outcomes',
    'import_possible_duplicates',
    'backtest_coverage_periods',
    'backtest_requests',
    'drafts',
    'journal_entries',
    'recalculation_jobs',
  ])(
    '[IMP-30] leaves every row as it was when the first write of %s fails, and the next save goes through under the number drawn',
    async (faulty) => {
      // A replacement with an event declined, one flagged and one held distinct from a dispute.
      const earlierId = await earlierImport();
      await recorded(earlierId, STORM_DAY);
      const playerEventId = await recorded(earlierId, DISPUTE_DAY, DISPUTE);
      await insertWithdrawalFingerprint(db, storm(MATCHING_DAY));
      const answers = [{ position: 3, playerEventId, answer: 'distinct_facts' }] as const;
      const replacement = { deletedCount: 1, correctedCount: 0 };
      const input = await inputOf(
        everyOutcome,
        { mode: 'replacement', declined: [1], answers },
        { replacement, refusedEvents: 1, flaggedEvents: 1 },
      );
      const before = await rowsOf();

      await expect(attempt(input, failAt(faulty))).rejects.toThrow(`The write of ${faulty} fails.`);

      expect(await rowsOf()).toStrictEqual(before);
      expect(await saved(input)).toMatchObject({ importNumber: 2, notRecordedCount: 1 });
    },
  );

  it('[CA-IMP-12] [IMP-24] refuses a result with a refused event until the partial import is confirmed, then saves the accepted ones and keeps one refusal', async () => {
    const input = await inputOf(everyOutcome);
    const error = { kind: 'confirmations_missing', missing: ['partial_import'] };

    expect(await attempt(input)).toMatchObject({ ok: false, error });
    await saved({ ...input, confirmations: { ...input.confirmations, refusedEvents: 1 } });

    expect(await daysNow()).toStrictEqual(ADDED_DAYS);
    expect(await requestNow()).toMatchObject({ status: 'imported' });
    expect(await remainingRefusals(db, request.id)).toMatchObject([{ position: 5 }]);
  });

  it('[CA-IMP-18] [IMP-08] imports into a canceled request only once it is confirmed, its cancellation kept', async () => {
    const reason = 'player_withdrawn';
    await db
      .update(schema.backtestRequests)
      .set({ status: 'canceled', canceledAt: new Date(START), cancellationReasonCode: reason })
      .where(eq(schema.backtestRequests.id, request.id));
    const cancellation = { at: START, reasonCode: reason };
    const input = await inputOf(emptyResult);
    const error = { kind: 'confirmations_missing', missing: ['canceled_request'] };

    expect(await attempt(input)).toMatchObject({ ok: false, error });
    expect(await requestNow()).toMatchObject({ status: 'canceled', cancellation });
    clock.advance(HOUR_MS);
    await saved({ ...input, confirmations: { ...input.confirmations, canceledRequest: true } });

    const imported = { status: 'imported', importedAt: SAVED_AT };
    expect(await requestNow()).toMatchObject({ ...imported, cancellation });
  });

  it('[CA-IMP-15] adds and changes no event when the same result is saved again in addition, the request keeping its first import instant', async () => {
    await saved(await inputOf(everyOutcome, {}, { refusedEvents: 1 }));
    const unchanged = [schema.events, schema.eventSources, schema.backtestRequests];
    const before = await rowsOf(unchanged);
    clock.advance(HOUR_MS);

    await saved(await inputOf(everyOutcome, {}, { refusedEvents: 1 }));

    expect(await rowsOf(unchanged)).toStrictEqual(before);
    expect(await history(db, PLAYER)).toMatchObject([
      { mode: 'addition', tally: { added: 0, duplicatesNotAdded: 3, sourcesAttached: 0 } },
      { mode: 'first_import', tally: { added: 3 } },
    ]);
  });

  it('[IMP-29] deletes the 20 events of the scope, 2 of them corrected, and leaves a detected event and one outside the scope as they were', async () => {
    const earlierId = await earlierImport();
    await insertDetectedEvent(db, { playerId: PLAYER, overrides: { referenceAt: DETECTED_AT } });
    await recorded(earlierId, OUTSIDE_DAY);
    const untouched = await eventsOfPlayer(db, PLAYER);
    const replaced: number[] = [];
    for (let day = 0; day < REPLACED; day += 1) {
      replaced.push(await recorded(earlierId, addDays(RUN_START, day)));
    }
    const corrected = replaced.slice(-CORRECTED);
    for (const playerEventId of corrected) {
      await db.insert(schema.eventCorrections).values({ playerEventId, field: 'description' });
    }
    const replacement = { deletedCount: REPLACED, correctedCount: CORRECTED };
    const input = await inputOf(
      everyOutcome,
      { mode: 'replacement' },
      { replacement, refusedEvents: 1 },
    );

    const { importId } = await saved(input);

    const left = await eventsOfPlayer(db, PLAYER);
    expect(left.slice(0, untouched.length)).toStrictEqual(untouched);
    expect(left.slice(untouched.length)).toMatchObject(
      ADDED_DAYS.map((on) => ({ originImportId: importId, referenceDate: { on } })),
    );
    const [row] = await db.select().from(schema.imports).where(eq(schema.imports.id, importId));
    expect(row).toMatchObject({ deletedByReplacementCount: 20, deletedCorrectedCount: 2 });
    expect(await db.select().from(schema.tallyExits)).toMatchObject(
      replaced.map(() => ({ importId, exitReason: 'replaced_at_import' })),
    );
    const journal = await db.select().from(schema.journalEntries);
    expect(journal.map(({ messageKey }) => messageKey)).toStrictEqual(['import_saved']);
  });

  it('[CA-IMP-28] [IMP-37] keeps nothing of a withdrawn event reported again and declined, but one more in the counter, and erases the fingerprint of a flagged one that is saved', async () => {
    const subjects = [storm(NEW_DAY), storm(MATCHING_DAY)];
    for (const subject of subjects) {
      await insertWithdrawalFingerprint(db, subject);
    }
    const confirmed = { refusedEvents: 1, flaggedEvents: 1 };
    const input = await inputOf(everyOutcome, { declined: [1] }, confirmed);
    const texts = [NEW_DAY, 'after a tense press conference', ...linksOf(1)];
    const textsHeld = async (): Promise<readonly string[]> => {
      const rows = Object.values(await rowsOf()).flatMap((held) => [...held]);
      return texts.filter((text) => rows.some((row) => row.includes(text)));
    };
    // Until the save, the draft of the pasted text holds them.
    expect(await textsHeld()).toStrictEqual(texts);

    expect(await saved(input)).toMatchObject({ notRecordedCount: 1 });

    expect(await textsHeld()).toStrictEqual([]);
    expect(await withdrawnEventCount(db)).toBe(1);
    expect(await matchesWithdrawalFingerprint(db, subjects)).toStrictEqual(['exact', 'none']);
  });

  it('[CA-BKT-14] [BKT-23] records the coverage of an empty result, imports its request and profiles the player, with no case once the recalculation has run', async () => {
    const input = await inputOf(emptyResult);
    expect(await isProfiled(db, PLAYER)).toBe(false);

    const { importId } = await saved(input);

    expect({
      coverage: await db.select().from(schema.backtestCoveragePeriods),
      request: await requestNow(),
      isProfiled: await isProfiled(db, PLAYER),
    }).toMatchObject({
      coverage: [{ ...COVERED, importId }],
      request: { status: 'imported' },
      isProfiled: true,
    });
    const jobs = await db.$count(schema.recalculationJobs);
    const ran = await processRecalculationJobs({ db, budget: { endsAt: SAVED_AT } }, []);
    expect([jobs, ran]).toStrictEqual([1, { ok: true, value: { kind: 'done' } }]);
    expect(await db.$count(schema.cases)).toBe(0);
  });

  it.each([
    {
      title: 'an unknown request',
      kind: 'request_not_found',
      given: async () => ({ ...(await inputOf(emptyResult)), requestId: request.id + 100 }),
    },
    {
      title: 'a digest that is not the one shown',
      kind: 'preview_out_of_date',
      given: async () => ({ ...(await inputOf(emptyResult)), shownDigest: 'another digest' }),
    },
    {
      title: 'a possible duplicate without its answer',
      kind: 'answers_missing',
      given: async () => {
        await recorded(await earlierImport(), DISPUTE_DAY, DISPUTE);
        return inputOf(everyOutcome, {}, { refusedEvents: 1 });
      },
    },
    {
      title: 'a refused event without its confirmation',
      kind: 'confirmations_missing',
      given: async () => inputOf(everyOutcome),
    },
  ])(
    '[CL-IHM-18] answers the refusal of $title as it is judged, every table unchanged and the draft still there',
    async ({ kind, given }) => {
      const input = await given();
      const judged = await db.transaction(async (tx) => lockAndJudge(tx, input));
      const before = await rowsOf();

      const answer = await attempt(input);

      expect(answer).toMatchObject({ ok: false, error: { kind } });
      expect(answer).toStrictEqual(judged);
      expect(await rowsOf()).toStrictEqual(before);
      expect(await db.$count(schema.drafts)).toBe(1);
    },
  );

  it('[IMP-30] throws, and writes nothing, for a covered type that the calendar gives, which no coverage holds', async () => {
    await insertCalendarType(db);
    await db
      .update(schema.backtestRequestTypes)
      .set({ eventTypeId: BIRTHDAY })
      .where(eq(schema.backtestRequestTypes.backtestRequestId, request.id));
    const input = await inputOf({ ...emptyResult, [COVERED_TYPES]: [BIRTHDAY] });
    const before = await rowsOf();

    await expect(attempt(input)).rejects.toThrow('was refused: calendar_derived_type.');

    expect(await rowsOf()).toStrictEqual(before);
  });

  it('[IMP-30] writes nothing when the matched event is deleted elsewhere during the save, and saves the preview that the next attempt gives', async () => {
    const stormId = await recorded(await earlierImport(), STORM_DAY);
    const input = await inputOf(everyOutcome, {}, { refusedEvents: 1 });
    const before = await rowsOf();
    const actual = await vi.importActual<typeof saveJudgment>('./save-judgment');
    vi.mocked(lockAndJudge).mockImplementationOnce(async (tx, judgedInput) => {
      const judged = await actual.lockAndJudge(tx, judgedInput);
      await tx.delete(schema.events).where(eq(schema.events.id, stormId));
      return judged;
    });

    await expect(attempt(input)).rejects.toThrow('Failed query: insert into');
    expect(await rowsOf()).toStrictEqual(before);

    await db.delete(schema.events).where(eq(schema.events.id, stormId));
    const next = await inputOf(everyOutcome, {}, { refusedEvents: 1 });
    const { shownDigest: digest } = next;
    const error = { kind: 'preview_out_of_date', checked: { ok: true, value: { digest } } };
    expect(await attempt(input)).toMatchObject({ ok: false, error });
    await saved(next);
    expect(await daysNow()).toStrictEqual(ADDED_DAYS);
  });
});
