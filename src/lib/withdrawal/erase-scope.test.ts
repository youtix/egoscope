import { and, asc, count, eq, sql } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';

import {
  cases,
  createTestDatabase,
  drafts,
  eventCorrections,
  events,
  eventSources,
  importEventOutcomes,
  importPossibleDuplicates,
  journalEntries,
  journalTechnicalDetails,
  recalculationJobs,
  sensitivityProfiles,
  tallyExits,
} from '@/lib/db';
import {
  fingerprintSubjectOf,
  matchesWithdrawalFingerprint,
  withdrawnEventCount,
} from '@/lib/events';
import { history } from '@/lib/imports';
import { list, record } from '@/lib/journal';
import { err, ok } from '@/lib/result';
import { processRecalculationJobs, requestFullRecalculation } from '@/lib/sensitivity';
import {
  birthdayOnNextGameDay,
  DATABASE_TEST_TIMEOUT_MS,
  insertDetectedEvent,
  insertEventSource,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
  MEDIA_STORM,
  profiledPlayer,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { eraseWithScope } from './erase-scope';

import type { EventEraser, ScopeRun, UnreadSentMessage } from './erase-scope';
import type { Database, Transaction } from '@/lib/db';
import type { StatsSourceAccess } from '@/lib/stats-source';
import type { EventRow, ImportRow, PlayerRow, RequestRow } from '@/lib/testing';

// The recalculation reads the first covered season through the statistics source: the fake.
vi.mock(import('@/lib/stats-source'), async (importOriginal) => {
  const original = await importOriginal();
  const access = (): StatsSourceAccess => ({ ok: true, source: original.fakeStatsSource() });
  return { ...original, statsSource: vi.fn(access) };
});

// 1 July 2025 at noon UTC, after the season and the request of the profiled player.
const T = toEpochMs(Date.UTC(2025, 6, 1, 12));
const LATER = toEpochMs(T + 3_600_000);
// What designates the withdrawn event, and nothing else of the database.
const WITHDRAWN_ON = '2025-02-13';
const WITHDRAWN_DESCRIPTION = 'A private matter that a single outlet reported once.';
const WITHDRAWN_URL = 'https://press.example.org/a-private-matter';
const SENT = [41, 42];
const UNREAD: UnreadSentMessage = { kind: 'unread_sent_message' };
const WITHDRAWAL: ScopeRun = { variant: { kind: 'withdrawal', sentMessageIds: SENT }, erasers: [] };

const scannedRow = z.object({ name: z.string(), content: z.string() });
const scanned = z.object({ rows: z.array(scannedRow) });
const tableName = z.object({ name: z.string() });
const listedTables = z.object({ rows: z.array(tableName) });
const columnsOf = z.record(z.string(), z.unknown());

/** A database of the test's own, on the clock T. */
async function database(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(T)));
  const created = await createTestDatabase();
  onTestFinished(created.close);
  return created.db;
}

type ImportedPair = Readonly<{
  player: PlayerRow;
  request: RequestRow;
  imported: ImportRow;
  withdrawn: EventRow;
  kept: EventRow;
}>;

/**
 * The first invented player's import, which added two media storms, each with its source
 * and its outcome row: the one to withdraw, of 13 February 2025, with a description of its
 * own, and one of 20 November 2024 that stays; and the owner's answer that names them as
 * distinct facts.
 */
async function importedPair(db: Database): Promise<ImportedPair> {
  await insertEventType(db);
  const player = await insertPlayer(db);
  const request = await insertRequest(db, { playerId: player.id });
  const imported = await insertImport(db, { request });
  const withdrawn = await insertHistoricalEvent(db, {
    playerId: player.id,
    originImportId: imported.id,
    overrides: { referenceDateOn: WITHDRAWN_ON, description: WITHDRAWN_DESCRIPTION },
  });
  const kept = await insertHistoricalEvent(db, {
    playerId: player.id,
    originImportId: imported.id,
  });
  const link = { url: WITHDRAWN_URL, cleanedUrl: WITHDRAWN_URL, publicationDateOn: WITHDRAWN_ON };
  await insertEventSource(db, { playerEventId: withdrawn.id, overrides: link });
  await insertEventSource(db, { playerEventId: kept.id });
  await db.insert(importEventOutcomes).values(
    [withdrawn, kept].map((event) => ({
      importId: imported.id,
      outcome: 'added' as const,
      playerEventId: event.id,
    })),
  );
  await db.insert(importPossibleDuplicates).values({
    importId: imported.id,
    resultPlayerEventId: kept.id,
    existingPlayerEventId: withdrawn.id,
    answer: 'distinct_facts',
  });
  return { player, request, imported, withdrawn, kept };
}

/** The media storm to withdraw of the first invented player's import. */
async function historicalEvent(db: Database): Promise<EventRow> {
  const { withdrawn } = await importedPair(db);
  return withdrawn;
}

/**
 * A media storm of the first invented player's import, written on 10 February 2025 and
 * placed at the instant 14 February 2025 at noon UTC: its fingerprint is that instant, so a
 * subject built from the written date would not be the one recorded.
 */
async function historicalEventWithTime(db: Database): Promise<EventRow> {
  await insertEventType(db);
  const player = await insertPlayer(db);
  const request = await insertRequest(db, { playerId: player.id });
  const imported = await insertImport(db, { request });
  return insertHistoricalEvent(db, {
    playerId: player.id,
    originImportId: imported.id,
    overrides: {
      referenceDateOn: '2025-02-10',
      referenceAt: new Date(Date.UTC(2025, 1, 14, 12)),
      referenceOffsetMinutes: 0,
      referenceDatePrecision: 'exact',
    },
  });
}

/** A media storm detected for the first invented player, with no Lot 2 row. */
async function detectedEvent(db: Database): Promise<EventRow> {
  await insertEventType(db);
  const player = await insertPlayer(db);
  return insertDetectedEvent(db, { playerId: player.id });
}

/** The event derived from the calendar for the first invented player's birthday game. */
async function calendarEvent(db: Database): Promise<EventRow> {
  const { event } = await birthdayOnNextGameDay(db);
  return event;
}

/** How many events each import of the player added, as its history counts them (IMP-37). */
async function addedByImports(db: Database, playerId: string): Promise<readonly number[]> {
  const imports = await history(db, playerId);
  return imports.map(({ tally }) => tally.added);
}

/** Erases the event `eventId` as `run` says, in a transaction of its own. */
const erase = async (db: Database, eventId: number, run: ScopeRun) =>
  db.transaction(async (tx) => eraseWithScope(tx, eventId, run));

/** Writes the server copy of the import draft of request `requestId`. */
async function importDraft(db: Database, requestId: number, text = 'Pasted result.') {
  await db
    .insert(drafts)
    .values({ kind: 'research_result', backtestRequestId: requestId, text, originDevice: 'phone' });
}

/** Whether the JSON text of a row holds the string `value` as one of its values. */
const hasValue = (content: string, value: string) => content.includes(JSON.stringify(value));

/**
 * Every table of the application that keeps a row naming `event` by its identifier, or
 * holding its source link as a value, its description, or its type and its date together
 * (CA-DSN-16).
 */
async function tablesDesignating(db: Database, event: EventRow): Promise<readonly string[]> {
  const listed = await db.execute(
    sql`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
  );
  const read = await db.execute(
    sql.join(
      listedTables
        .parse(listed)
        .rows.map(
          ({ name }) =>
            sql`select ${name}::text as name, row_to_json(t)::text as content from ${sql.identifier(name)} t`,
        ),
      sql` union all `,
    ),
  );
  const designating = scanned.parse(read).rows.filter(({ name, content }) => {
    const columns = Object.entries(columnsOf.parse(JSON.parse(content)));
    const isNamed = columns.some(
      ([column, value]) =>
        value === event.id &&
        (column.endsWith('event_id') || (name === 'events' && column === 'id')),
    );
    return (
      isNamed ||
      hasValue(content, WITHDRAWN_URL) ||
      content.includes(WITHDRAWN_DESCRIPTION) ||
      (hasValue(content, event.eventTypeId) && hasValue(content, WITHDRAWN_ON))
    );
  });
  return [...new Set(designating.map(({ name }) => name))].toSorted((a, b) =>
    a.localeCompare(b, 'en'),
  );
}

/** An event eraser that records the sent messages' identifiers it is given, then lets the erasure go on. */
function recordingEraser(given: (readonly number[] | null)[]): EventEraser {
  return async (_tx, _eventId, sentMessageIds) => {
    given.push(sentMessageIds);
    await Promise.resolve();
    return ok(undefined);
  };
}

/** What a sub-step sees of `event`: its row, its import outcome rows and its fingerprint. */
async function stateOf(tx: Transaction, event: EventRow) {
  const [row] = await tx.select({ rows: count() }).from(events).where(eq(events.id, event.id));
  const [outcomes] = await tx
    .select({ rows: count() })
    .from(importEventOutcomes)
    .where(eq(importEventOutcomes.playerEventId, event.id));
  const [fingerprint] = await matchesWithdrawalFingerprint(tx, [fingerprintSubjectOf(event)]);
  return { events: row?.rows, outcomes: outcomes?.rows, fingerprint };
}

/** The profiled player, his first event, to withdraw, and his second. */
async function profiledPair(db: Database) {
  const profiled = await profiledPlayer(db);
  const [withdrawn, other] = profiled.events;
  if (withdrawn === undefined || other === undefined) {
    throw new Error('The profiled player has seven events.');
  }
  return { player: profiled.player, withdrawn, other };
}

/**
 * The profiled player, his first event moved into the case of his second, recorded an
 * hour later, so that the case keeps another event, and the case's creation at T.
 */
async function sharedCase(db: Database) {
  const { player, withdrawn, other } = await profiledPair(db);
  await db
    .update(events)
    .set({ createdAt: new Date(T) })
    .where(eq(events.id, withdrawn.id));
  await db
    .update(events)
    .set({ caseId: withdrawn.caseId, createdAt: new Date(LATER) })
    .where(eq(events.id, other.id));
  await db
    .update(cases)
    .set({ createdAt: new Date(T) })
    .where(eq(cases.playerId, player.id));
  return { player, withdrawn };
}

/**
 * What an erasure of `event` left: its row, the ledger, the exits, the jobs, the references
 * of the entries "an event was withdrawn", and whether its case was rebuilt.
 */
async function traceOf(db: Database, event: EventRow) {
  const caseId = event.caseId ?? 0;
  const [left] = await db.select({ rows: count() }).from(events).where(eq(events.id, event.id));
  const { playerId, playerEventId, eventTypeId, caseId: entryCaseId } = journalEntries;
  const entries = await db
    .select({ playerId, playerEventId, eventTypeId, caseId: entryCaseId })
    .from(journalEntries)
    .where(eq(journalEntries.messageKey, 'event_withdrawn'));
  const [kept] = await db
    .select({ createdAt: cases.createdAt })
    .from(cases)
    .where(eq(cases.id, caseId));
  const [fingerprint] = await matchesWithdrawalFingerprint(db, [fingerprintSubjectOf(event)]);
  const { scope, playerIds, eventTypeIds, cause } = recalculationJobs;
  return {
    left: left?.rows,
    counter: await withdrawnEventCount(db),
    fingerprint,
    exits: await db.select({ reason: tallyExits.exitReason }).from(tallyExits),
    jobs: await db.select({ scope, playerIds, eventTypeIds, cause }).from(recalculationJobs),
    entries,
    caseRebuilt: kept?.createdAt.getTime() === LATER,
  };
}

describe('the erasure with a withdrawal’s scope', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[CA-DSN-16] [DSN-27] [DSN-29] [IMP-37] grows the counter by one, and no table keeps a row naming the withdrawn event, its link, or its type and date', async () => {
    const db = await database();
    const { player, request, withdrawn } = await importedPair(db);
    await importDraft(db, request.id, `The result reports: ${WITHDRAWN_DESCRIPTION}`);
    await db.transaction(async (tx) =>
      record(tx, {
        messageKey: 'historical_event_corrected',
        playerEventId: withdrawn.id,
        technicalDetails: { operation: 'correction', items: 1 },
      }),
    );
    const before = await tablesDesignating(db, withdrawn);

    await expect(erase(db, withdrawn.id, WITHDRAWAL)).resolves.toStrictEqual(ok(undefined));

    expect(before).toStrictEqual([
      'drafts',
      'event_sources',
      'events',
      'import_event_outcomes',
      'import_possible_duplicates',
      'journal_entries',
    ]);
    const [details] = await db.select({ rows: count() }).from(journalTechnicalDetails);
    expect({
      counter: await withdrawnEventCount(db),
      designating: await tablesDesignating(db, withdrawn),
      added: await addedByImports(db, player.id),
      duplicates: await db.select().from(importPossibleDuplicates),
      details: details?.rows,
    }).toStrictEqual({ counter: 1, designating: [], added: [1], duplicates: [], details: 0 });
  });

  it('[DSN-27] [CL-DSN-22] discards the import drafts of every request of the player, whatever its status, with no journal entry, and keeps the exploration drafts', async () => {
    const db = await database();
    const { player, request, withdrawn } = await importedPair(db);
    const waiting = await insertRequest(db, { playerId: player.id });
    const canceled = await insertRequest(db, {
      playerId: player.id,
      overrides: { status: 'canceled', canceledAt: new Date(T) },
    });
    const other = await insertPlayer(db, { source: 'p02' });
    const othersRequest = await insertRequest(db, { playerId: other.id });
    for (const { id } of [request, waiting, canceled, othersRequest]) {
      await importDraft(db, id);
    }
    await db.insert(drafts).values([
      {
        kind: 'exploration_response',
        explorationEventTypeId: MEDIA_STORM,
        text: 'Targeted.',
        originDevice: 'phone',
      },
      { kind: 'exploration_response', text: 'General.', originDevice: 'laptop' },
    ]);

    await erase(db, withdrawn.id, WITHDRAWAL);

    const left = await db
      .select({ kind: drafts.kind, requestId: drafts.backtestRequestId, text: drafts.text })
      .from(drafts)
      .orderBy(asc(drafts.id));
    const entries = await db.select({ key: journalEntries.messageKey }).from(journalEntries);
    expect({ left, entries }).toStrictEqual({
      left: [
        { kind: 'research_result', requestId: othersRequest.id, text: 'Pasted result.' },
        { kind: 'exploration_response', requestId: null, text: 'Targeted.' },
        { kind: 'exploration_response', requestId: null, text: 'General.' },
      ],
      entries: [{ key: 'event_withdrawn' }],
    });
  });

  it('[CL-DSN-16] runs the event erasers after the fingerprint and before any Lot 1 row goes, with the sent messages’ identifiers', async () => {
    const db = await database();
    const { withdrawn } = await importedPair(db);
    const seen: unknown[] = [];
    const observer: EventEraser = async (tx, eventId, sentMessageIds) => {
      seen.push({
        eventId,
        sentMessageIds,
        ...(await stateOf(tx, withdrawn)),
      });
      return ok(undefined);
    };

    await erase(db, withdrawn.id, { ...WITHDRAWAL, erasers: [observer] });

    expect(seen).toStrictEqual([
      { eventId: withdrawn.id, sentMessageIds: SENT, events: 1, outcomes: 1, fingerprint: 'exact' },
    ]);
  });

  it('[CL-DSN-16] [CL-TEL-09] stops at a refusing eraser, before the later erasers and every Lot 1 step, and answers the refusal', async () => {
    const db = await database();
    const { withdrawn } = await importedPair(db);
    const later: (readonly number[] | null)[] = [];
    const refusing: EventEraser = async () => {
      await Promise.resolve();
      return err(UNREAD);
    };

    const erased = await erase(db, withdrawn.id, {
      ...WITHDRAWAL,
      erasers: [refusing, recordingEraser(later)],
    });

    expect({ erased, later, counter: await withdrawnEventCount(db) }).toStrictEqual({
      erased: err(UNREAD),
      later: [],
      counter: 0,
    });
    expect(await db.transaction(async (tx) => stateOf(tx, withdrawn))).toMatchObject({
      events: 1,
      outcomes: 1,
    });
  });

  it('[CL-TRV-10] refuses an event that no longer exists and changes nothing, the entries that named it reading as an item that no longer exists', async () => {
    const db = await database();
    const withdrawn = await historicalEvent(db);
    await db.transaction(async (tx) =>
      record(tx, { messageKey: 'historical_event_corrected', playerEventId: withdrawn.id }),
    );
    await erase(db, withdrawn.id, WITHDRAWAL);
    const before = await traceOf(db, withdrawn);

    await expect(erase(db, withdrawn.id, WITHDRAWAL)).resolves.toStrictEqual(
      err({ kind: 'no_longer_exists' }),
    );

    const { entries } = await list(db, { timeZone: 'UTC', pageSize: 10 });
    expect({
      trace: await traceOf(db, withdrawn),
      texts: entries.map(({ text }) => text),
    }).toStrictEqual({
      trace: before,
      texts: [
        'An event was withdrawn. It and every trace of it are erased, and the profiles are recalculated. What to do: nothing.',
        'You corrected an item that no longer exists. Its case and the profiles concerned are recalculated. What to do: nothing.',
      ],
    });
  });
});

/** The job of the cases of the player's media storms, after a requalification or a split. */
const casesJob = (playerId: string) => ({
  scope: 'event_or_case_change',
  playerIds: [playerId],
  eventTypeIds: [MEDIA_STORM],
  cause: 'event_corrected_or_removed',
});

describe('the variants of the erasure', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  const NOTHING = { left: 0, counter: 0, fingerprint: 'none', exits: [], jobs: [], entries: [] };
  const NAMING_NOTHING = { playerId: null, playerEventId: null, eventTypeId: null, caseId: null };
  const WITHDRAWN = {
    ...NOTHING,
    counter: 1,
    fingerprint: 'exact',
    jobs: [{ scope: 'full', playerIds: null, eventTypeIds: null, cause: 'recalculation' }],
    entries: [NAMING_NOTHING],
  };
  const forItsCases = (playerId: string) => ({
    ...NOTHING,
    exits: [{ reason: 'erased' }],
    jobs: [casesJob(playerId)],
    caseRebuilt: true,
  });

  const VARIANTS: readonly Readonly<{
    variant: ScopeRun['variant'];
    expected: (playerId: string) => object;
  }>[] = [
    {
      variant: { kind: 'withdrawal', sentMessageIds: SENT },
      expected: () => ({ ...WITHDRAWN, caseRebuilt: true }),
    },
    {
      variant: { kind: 'player_deletion', sentMessageIds: SENT },
      expected: () => ({ ...NOTHING, counter: 1, caseRebuilt: false }),
    },
    { variant: { kind: 'requalification_erasure', sentMessageIds: SENT }, expected: forItsCases },
    { variant: { kind: 'split_erasure', sentMessageIds: SENT }, expected: forItsCases },
    {
      variant: { kind: 'restore_reapplication' },
      expected: () => ({ ...NOTHING, caseRebuilt: true }),
    },
  ];

  it.each(VARIANTS)(
    '[DSN-27] [CL-TAX-09] [CL-TRV-06] [CL-SUI-17] erases the event for $variant.kind, records what that variant records, and rebuilds its case as it asks',
    async ({ variant, expected }) => {
      const db = await database();
      const { player, withdrawn } = await sharedCase(db);
      const given: (readonly number[] | null)[] = [];

      const erased = await erase(db, withdrawn.id, { variant, erasers: [recordingEraser(given)] });

      expect({ erased, given }).toStrictEqual({
        erased: ok(undefined),
        given: ['sentMessageIds' in variant ? SENT : null],
      });
      expect(await traceOf(db, withdrawn)).toStrictEqual(expected(player.id));
    },
  );

  it.each([
    { origin: 'historical event dated to the day', write: historicalEvent },
    { origin: 'historical event with a time', write: historicalEventWithTime },
    { origin: 'calendar-derived event', write: calendarEvent },
    { origin: 'detected event', write: detectedEvent },
  ])(
    '[DSN-26] [DSN-29] [CL-DSN-09] [CL-TRV-10] withdraws a $origin alike: no tally exit, its fingerprint, the counter, an entry naming nothing, the full recalculation',
    async ({ write }) => {
      const db = await database();
      const event = await write(db);

      await expect(erase(db, event.id, WITHDRAWAL)).resolves.toStrictEqual(ok(undefined));

      expect(await traceOf(db, event)).toStrictEqual({ ...WITHDRAWN, caseRebuilt: false });
    },
  );

  it('[CA-DSN-09] [CA-DSN-16] [DSN-26] [DSN-27] erases a historical event counted in a profile with its sources, context, corrections and case, and the recalculation leaves the profile without it', async () => {
    const db = await database();
    const { player, withdrawn } = await profiledPair(db);
    await insertEventSource(db, { playerEventId: withdrawn.id });
    await db.insert(eventCorrections).values({ playerEventId: withdrawn.id, field: 'description' });
    const recalculate = async () => processRecalculationJobs({ db, budget: { endsAt: LATER } }, []);
    await db.transaction(async (tx) => requestFullRecalculation(tx, 'parameter_change'));
    await recalculate();
    const profile = async () =>
      db
        .select({ eventCount: sensitivityProfiles.eventCount })
        .from(sensitivityProfiles)
        .where(
          and(
            eq(sensitivityProfiles.playerId, player.id),
            eq(sensitivityProfiles.view, 'all_cases'),
          ),
        );
    const before = await profile();

    await erase(db, withdrawn.id, WITHDRAWAL);

    await expect(recalculate()).resolves.toStrictEqual(ok({ kind: 'done' }));
    const caseId = withdrawn.caseId ?? 0;
    expect({
      before,
      after: await profile(),
      event: await db.select().from(events).where(eq(events.id, withdrawn.id)),
      sources: await db
        .select()
        .from(eventSources)
        .where(eq(eventSources.playerEventId, withdrawn.id)),
      corrections: await db
        .select()
        .from(eventCorrections)
        .where(eq(eventCorrections.playerEventId, withdrawn.id)),
      itsCase: await db.select().from(cases).where(eq(cases.id, caseId)),
    }).toStrictEqual({
      before: [{ eventCount: 7 }],
      after: [{ eventCount: 6 }],
      event: [],
      sources: [],
      corrections: [],
      itsCase: [],
    });
  });
});
