import { beforeEach, describe, expect, it } from 'vitest';

import { alertSheetOutcomes, cases, createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertDetectedEvent,
  insertEventType,
  insertExpectedGame,
  insertPlayer,
  insertSheetCaveat,
  insertSheetEvent,
  insertSheetSection,
  insertSheetSnapshot,
  insertSheetUpdate,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { concernedSheetIds, concernedSheetsOf, lockConcernedSheets } from './erase-plan-rows';

import type { ConcernedSheet } from './erase-plan-rows';
import type { alertSheetSections, Database, Transaction } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 12, 0));
const HOUR_MS = 3_600_000;
const TRADE_REQUEST = 'trade-request';
// The type that the factories write an event and its sheet under.
const MEDIA_STORM = 'media-storm';

/** An instant `hours` after AT, as a column takes it. */
const at = (hours: number): Date => new Date(AT + hours * HOUR_MS);

/** The one read of the four links, as the database receives it. */
const LINKS_READ = [
  '(((select "alert_sheet_sections"."alert_sheet_id" from "alert_sheet_events"',
  'inner join "alert_sheet_sections" on "alert_sheet_sections"."id" = "alert_sheet_events"."alert_sheet_section_id"',
  'where "alert_sheet_events"."player_event_id" = $1)',
  'union (select "alert_sheet_id" from "alert_sheet_sections" where "alert_sheet_sections"."vacated_by_event_id" = $2))',
  'union (select "alert_sheet_id" from "alert_sheet_updates" where "alert_sheet_updates"."player_event_id" = $3))',
  'union (select "alert_sheet_id" from "alert_sheet_caveats" where "alert_sheet_caveats"."player_event_id" = $4)',
  // Drizzle closes the order of a union with a space.
  'order by "alert_sheet_id" asc ',
].join(' ');

/** The lock of two sheets' rows, as the database receives it. */
const LOCK_OF_TWO =
  'select "id" from "alert_sheets" where "alert_sheets"."id" in ($1, $2) order by "alert_sheets"."id" asc for update';

type Statement = Readonly<{ query: string; params: readonly unknown[] }>;

/** The read of the four links of the event, with its parameters. */
const linksReadOf = (eventId: number): Statement => ({
  query: LINKS_READ,
  params: [eventId, eventId, eventId, eventId],
});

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

describe('the sheets that an erasure concerns', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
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

  /** A sheet of the player with its initial section, written with `section` over the factory's. */
  async function newSheet(
    section: Partial<typeof alertSheetSections.$inferInsert> = {},
  ): Promise<Readonly<{ sheetId: number; sectionId: number }>> {
    const { id: sheetId } = await insertAlertSheet(db, { playerId });
    const { id: sectionId } = await insertSheetSection(db, {
      alertSheetId: sheetId,
      overrides: section,
    });
    return { sheetId, sectionId };
  }

  /** An update entry of the sheet that names the event. */
  async function nameInUpdate(alertSheetId: number, playerEventId: number) {
    return insertSheetUpdate(db, { alertSheetId, overrides: { playerEventId } });
  }

  /** A caveat of the sheet that names the event. */
  async function nameInCaveat(alertSheetId: number, playerEventId: number) {
    return insertSheetCaveat(db, { alertSheetId, overrides: { playerEventId } });
  }

  /** The statements that `work` sends inside one transaction, and what it answers. */
  async function recorded<T>(work: (tx: Transaction) => Promise<T>) {
    const statements: Statement[] = [];
    const answer = await db.transaction(async (tx) => {
      recordStatements(tx, statements);
      return work(tx);
    });
    return { statements, answer };
  }

  /** What `concernedSheetsOf` answers inside a transaction, and the statements it sends. */
  async function readRows(eventId: number) {
    return recorded(async (tx) => concernedSheetsOf(tx, eventId));
  }

  it('[ALE-30] names each sheet linked to the event by one link alone, ascending, and no sheet linked to another event', async () => {
    const eventId = await newEvent();
    const otherId = await newEvent();
    // Written in the reverse of the order in which the read lists the links.
    const byCaveat = await newSheet();
    await nameInCaveat(byCaveat.sheetId, eventId);
    const byUpdate = await newSheet();
    await nameInUpdate(byUpdate.sheetId, eventId);
    const byVacating = await newSheet({ vacatedByEventId: eventId });
    const byHolding = await newSheet();
    await insertSheetEvent(db, { sectionId: byHolding.sectionId, playerEventId: eventId });
    const unrelated = await newSheet({ vacatedByEventId: otherId });
    await insertSheetEvent(db, { sectionId: unrelated.sectionId, playerEventId: otherId });
    await nameInUpdate(unrelated.sheetId, otherId);
    await nameInCaveat(unrelated.sheetId, otherId);

    const ids = await concernedSheetIds(db, eventId);

    expect(ids).toStrictEqual([
      byCaveat.sheetId,
      byUpdate.sheetId,
      byVacating.sheetId,
      byHolding.sheetId,
    ]);
  });

  it('[ALE-30] names a sheet with several links once', async () => {
    const eventId = await newEvent();
    const { sheetId, sectionId } = await newSheet();
    await insertSheetEvent(db, { sectionId, playerEventId: eventId });
    await insertSheetSection(db, {
      alertSheetId: sheetId,
      overrides: { kind: 'later_event', eventTypeId: TRADE_REQUEST, vacatedByEventId: eventId },
    });
    await nameInUpdate(sheetId, eventId);
    await nameInUpdate(sheetId, eventId);
    await nameInCaveat(sheetId, eventId);

    await expect(concernedSheetIds(db, eventId)).resolves.toStrictEqual([sheetId]);
  });

  it('[ALE-30] names no sheet for an event on none', async () => {
    const eventId = await newEvent();
    const { sectionId } = await newSheet();
    await insertSheetEvent(db, { sectionId, playerEventId: await newEvent() });

    await expect(concernedSheetIds(db, eventId)).resolves.toStrictEqual([]);
  });

  it('[ALE-30] [CL-ALE-16] locks the rows of the sheets for update in ascending id, after the one read of the links', async () => {
    const eventId = await newEvent();
    const naming = await newSheet();
    await nameInUpdate(naming.sheetId, eventId);
    const holding = await newSheet();
    await insertSheetEvent(db, { sectionId: holding.sectionId, playerEventId: eventId });

    const { statements, answer } = await recorded(async (tx) => [
      await lockConcernedSheets(tx, eventId),
      await lockConcernedSheets(tx, eventId),
    ]);

    const ids = [naming.sheetId, holding.sheetId];
    const call = [linksReadOf(eventId), { query: LOCK_OF_TWO, params: ids }];
    expect(statements).toStrictEqual([...call, ...call]);
    expect(answer).toStrictEqual([ids, ids]);
  });

  it('[CL-ALE-16] sends no lock for an event that no sheet concerns', async () => {
    const eventId = await newEvent();
    await newSheet();

    const { statements, answer } = await recorded(async (tx) => lockConcernedSheets(tx, eventId));

    expect(statements).toStrictEqual([linksReadOf(eventId)]);
    expect(answer).toStrictEqual([]);
  });

  it('[ALE-30] gives the rows of each sheet concerned on that sheet, in ascending id, and nothing of another', async () => {
    const eventId = await newEvent();
    const [second, third, fourth] = [await newEvent(), await newEvent(), await newEvent()];
    const holding = await insertAlertSheet(db, { playerId });
    const vacated = await insertAlertSheet(db, { playerId });
    const unrelated = await insertAlertSheet(db, { playerId });
    const sectionOf = async (
      alertSheetId: number,
      overrides: Partial<typeof alertSheetSections.$inferInsert> = {},
    ) => insertSheetSection(db, { alertSheetId, overrides });
    // The rows of the sheets are written in turn, so that a list in the order of the ids
    // mixes them.
    const holdingInitial = await sectionOf(holding.id);
    const vacatedInitial = await sectionOf(vacated.id, { vacatedByEventId: eventId });
    const unrelatedInitial = await sectionOf(unrelated.id);
    const holdingLater = await sectionOf(holding.id, {
      kind: 'later_event',
      eventTypeId: TRADE_REQUEST,
      addedAt: at(1),
    });
    const eventOn = async (sectionId: number, playerEventId: number) =>
      insertSheetEvent(db, { sectionId, playerEventId });
    const first = await eventOn(holdingInitial.id, eventId);
    const other = await eventOn(vacatedInitial.id, second);
    await eventOn(unrelatedInitial.id, third);
    const later = await eventOn(holdingLater.id, fourth);
    const updateOf = async (alertSheetId: number, hours: number) =>
      insertSheetUpdate(db, { alertSheetId, overrides: { occurredAt: at(hours) } });
    const holdingUpdate = await updateOf(holding.id, 1);
    const vacatedUpdate = await updateOf(vacated.id, 2);
    await updateOf(unrelated.id, 3);
    const holdingLastUpdate = await updateOf(holding.id, 4);
    const gameOf = async (alertSheetId: number) =>
      insertExpectedGame(db, { alertSheetId, gameId: null });
    const holdingGame = await gameOf(holding.id);
    const vacatedGame = await gameOf(vacated.id);
    await gameOf(unrelated.id);
    const [outcome] = await db
      .insert(alertSheetOutcomes)
      .values({ alertSheetEventId: first.id, recordedAt: at(5) })
      .returning();
    const profile = await insertSheetSnapshot(db, { owner: { outcomeId: outcome?.id ?? 0 } });
    await insertSheetSnapshot(db, { owner: { sectionId: holdingInitial.id } });

    const sheets = await concernedSheetsOf(db, eventId);

    const expected: readonly ConcernedSheet[] = [
      {
        sheet: holding,
        sections: [holdingInitial, holdingLater],
        sheetEvents: [first, later],
        updates: [holdingUpdate, holdingLastUpdate],
        expectedGames: [holdingGame],
        outcomes: [{ outcomeId: outcome?.id ?? 0, eventId, caseId: null, snapshotId: profile.id }],
      },
      {
        sheet: vacated,
        sections: [vacatedInitial],
        sheetEvents: [other],
        updates: [vacatedUpdate],
        expectedGames: [vacatedGame],
        outcomes: [],
      },
    ];
    expect(sheets).toStrictEqual(expected);
  });

  it('[ALE-30] keeps the updates and the expected games of a sheet with no section left', async () => {
    const eventId = await newEvent();
    const sheet = await insertAlertSheet(db, { playerId });
    const update = await nameInUpdate(sheet.id, eventId);
    const game = await insertExpectedGame(db, { alertSheetId: sheet.id, gameId: null });

    await expect(concernedSheetsOf(db, eventId)).resolves.toStrictEqual([
      {
        sheet,
        sections: [],
        sheetEvents: [],
        updates: [update],
        expectedGames: [game],
        outcomes: [],
      },
    ]);
  });

  it('[ALE-30] gives no sheet for an event on none', async () => {
    const eventId = await newEvent();
    await newSheet();

    await expect(concernedSheetsOf(db, eventId)).resolves.toStrictEqual([]);
  });

  /** A case of the player that awaits its game. */
  async function newCase(): Promise<number> {
    const [row] = await db
      .insert(cases)
      .values({
        playerId,
        eventTypeId: MEDIA_STORM,
        origin: 'tracked',
        status: 'awaiting_game',
        statusReason: 'statistics_pending',
        referenceInstantOrigin: 'known_instant',
        referenceInstantAt: at(-48),
      })
      .returning({ id: cases.id });
    return row?.id ?? 0;
  }

  /** The outcome of the event, placed on the section, recorded without a profile. */
  async function outcomeOf(sectionId: number, playerEventId: number): Promise<number> {
    const sheetEvent = await insertSheetEvent(db, { sectionId, playerEventId });
    const [row] = await db
      .insert(alertSheetOutcomes)
      .values({ alertSheetEventId: sheetEvent.id, recordedAt: at(1) })
      .returning({ id: alertSheetOutcomes.id });
    return row?.id ?? 0;
  }

  it('[ALE-30] [CL-ALE-25] gives the outcomes of each sheet in ascending event id, with or without a profile, a dismissed event and an event with no case included', async () => {
    const shared = await newCase();
    const dismissedCase = await newCase();
    const shown = await newEvent({ caseId: shared });
    const sharing = await newEvent({ caseId: shared });
    const dismissed = await newEvent({
      caseId: dismissedCase,
      detectedStatus: 'dismissed',
      dismissalReason: 'old_fact',
      dismissedAt: at(2),
    });
    const caseless = await newEvent();
    const first = await newSheet();
    const second = await newSheet({ vacatedByEventId: shown });
    // Written in the reverse order of the event ids.
    const caselessOutcome = await outcomeOf(second.sectionId, caseless);
    const dismissedOutcome = await outcomeOf(second.sectionId, dismissed);
    const sharingOutcome = await outcomeOf(first.sectionId, sharing);
    const shownOutcome = await outcomeOf(first.sectionId, shown);
    const profile = await insertSheetSnapshot(db, { owner: { outcomeId: shownOutcome } });

    const sheets = await concernedSheetsOf(db, shown);

    expect(sheets.map(({ sheet, outcomes }) => ({ sheetId: sheet.id, outcomes }))).toStrictEqual([
      {
        sheetId: first.sheetId,
        outcomes: [
          { outcomeId: shownOutcome, eventId: shown, caseId: shared, snapshotId: profile.id },
          { outcomeId: sharingOutcome, eventId: sharing, caseId: shared, snapshotId: null },
        ],
      },
      {
        sheetId: second.sheetId,
        outcomes: [
          {
            outcomeId: dismissedOutcome,
            eventId: dismissed,
            caseId: dismissedCase,
            snapshotId: null,
          },
          { outcomeId: caselessOutcome, eventId: caseless, caseId: null, snapshotId: null },
        ],
      },
    ]);
  });

  it('[ALE-30] reads each table with one statement by the ids of the sheets, whatever their number, and locks nothing', async () => {
    const eventId = await newEvent();
    const unlinkedId = await newEvent();
    const holding = await newSheet();
    await insertSheetEvent(db, { sectionId: holding.sectionId, playerEventId: eventId });
    const ofOne = await readRows(eventId);
    const vacated = await newSheet({ vacatedByEventId: eventId });
    const ofTwo = await readRows(eventId);
    await newSheet({ vacatedByEventId: eventId });
    const ofThree = await readRows(eventId);
    const ofNone = await readRows(unlinkedId);

    const ids = [holding.sheetId, vacated.sheetId];
    expect(ofTwo.statements[0]).toStrictEqual(linksReadOf(eventId));
    expect(
      ofTwo.statements
        .slice(1)
        .map(({ query, params }) => [query.slice(query.indexOf(' order by ')), params]),
    ).toStrictEqual([
      [' order by "alert_sheets"."id" asc', ids],
      [' order by "alert_sheet_sections"."id" asc', ids],
      [' order by "alert_sheet_events"."id" asc', ids],
      [' order by "alert_sheet_updates"."id" asc', ids],
      [' order by "alert_sheet_expected_games"."id" asc', ids],
      [' order by "events"."id" asc', ids],
    ]);
    expect([ofOne.statements.length, ofThree.statements.length]).toStrictEqual([
      ofTwo.statements.length,
      ofTwo.statements.length,
    ]);
    const all = [ofOne, ofTwo, ofThree].flatMap(({ statements }) => statements);
    expect(
      all.filter(({ query }) => !/^\(*select /.test(query) || query.endsWith(' for update')),
    ).toStrictEqual([]);
    expect(ofNone.statements).toStrictEqual([linksReadOf(unlinkedId)]);
  });
});
