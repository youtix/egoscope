import { and, asc, count, eq, isNotNull, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  backtestCoveragePeriods,
  backtestRequests,
  backtestRequestTypes,
  createTestDatabase,
  eventTypes,
  eventTypeStatusChanges,
  followedPlayers,
  journalEntries,
  outboxFacts,
  playerIndicators,
  typeSheetVersions,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertEventType,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest as insertRequestRow,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { acceptSupplement, proposedSupplements } from './supplements';

import type {
  AcceptedSupplement,
  SupplementAcceptance,
  SupplementOffer,
  SupplementProposal,
  SupplementRefusal,
  UncoveredType,
} from './supplements';
import type { Database } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { EventTypeRow, LeaguePlayer, PlayerRow, RequestRow, TypePeriod } from '@/lib/testing';

// 10:00 UTC on 11 November 2026 is the 11th in Paris, the owner's zone by default.
const NOW = toEpochMs(Date.UTC(2026, 10, 11, 10, 0));
// 23:30 UTC on 11 November 2026 is 00:30 on 12 November in Paris.
const PARIS_MIDNIGHT_PAST = fixedClock(toEpochMs(Date.UTC(2026, 10, 11, 23, 30)));
const TODAY = '2026-11-11';
const FIRST_GAME_ON = '2019-10-23';
const SEASON_END = '2022-06-30';
const AFTER_SEASON = '2022-07-01';
const FEUD = 'public-feud';
const RECORD = 'record-approach';
const NAMES = { [FEUD]: 'Public feud', [RECORD]: 'Record approach' };
// Instants of the taxonomy and of the requests, all before the clock's.
const SEP_1 = new Date(Date.UTC(2026, 8, 1));
const OCT_1 = new Date(Date.UTC(2026, 9, 1));
const NOV_5 = new Date(Date.UTC(2026, 10, 5));
const NOV_8 = new Date(Date.UTC(2026, 10, 8));
const CREATE: SupplementOffer = { action: 'create' };

/** Records every statement that `db` sends from now on, as its query logger receives them. */
function recordStatements(db: Database, statements: string[]): void {
  const logQuery = (query: string) => {
    statements.push(query);
  };
  Object.assign(db._.session, { logger: { logQuery } });
}

function covers(eventTypeId: string, startOn: string, endOn: string): TypePeriod {
  return { eventTypeId, startOn, endOn };
}
const ref = ({ id, name }: EventTypeRow) => ({ id, name });
const named = ({ id, displayName }: PlayerRow) => ({ id, displayName });
const open = ({ id, reference }: RequestRow) => ({ id, reference, created: false });

function typeProposal(player: PlayerRow, type: EventTypeRow, offer = CREATE): SupplementProposal {
  return { player: named(player), offer, proposal: 'type', eventType: ref(type) };
}

function importProposal(player: PlayerRow, importId: number, types: readonly UncoveredType[]) {
  return { player: named(player), offer: CREATE, proposal: 'incomplete_import', importId, types };
}

/** The request that an acceptance created first, by its id; 0 when it created none. */
function firstId(accepted: Result<readonly AcceptedSupplement[], SupplementRefusal>): number {
  return accepted.ok ? (accepted.value[0]?.request.id ?? 0) : 0;
}

describe('the proposed supplements', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let storm: EventTypeRow;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(NOW));
    storm = await insertEventType(db);
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** What a profiled player's request planned and his import covered, and when. */
  type Profile = Readonly<{
    planned?: readonly TypePeriod[];
    covered?: readonly TypePeriod[];
    createdOn?: string;
    createdAt?: Date;
  }>;

  /**
   * A profiled player: one request, created on 2 November 2026 by default and planning
   * what its import covers, the media storm from his first NBA game to that day.
   */
  async function profile(source: LeaguePlayer, displayName: string, given: Profile = {}) {
    const { createdOn = '2026-11-02', createdAt = SEP_1 } = given;
    const covered = given.covered ?? [covers(MEDIA_STORM, FIRST_GAME_ON, createdOn)];
    const player = await insertPlayer(db, { source, overrides: { displayName } });
    const request = await insertRequestRow(db, {
      playerId: player.id,
      types: given.planned ?? covered,
      overrides: { createdOn, createdAt },
    });
    const imported = await insertImport(db, { request, covered, importedAt: new Date(NOW) });
    return { player, request, imported };
  }

  async function addType(id: typeof FEUD | typeof RECORD) {
    return insertEventType(db, { id, name: NAMES[id] });
  }

  /** Validates or reactivates a type at `at` (TAX-20, TAX-32). */
  async function moveToValidated(eventTypeId: string, at: Date, from: 'proposed' | 'withdrawn') {
    await db
      .insert(eventTypeStatusChanges)
      .values({ eventTypeId, changedAt: at, fromStatus: from, toStatus: 'validated' });
  }

  /** Gives a type a broadening version 2 at `at`, in force (TAX-24, CL-BKT-05 rule 1). */
  async function broaden(eventTypeId: string, at: Date) {
    await db.insert(typeSheetVersions).values({
      eventTypeId,
      versionNumber: 2,
      createdAt: at,
      kind: 'substantive_change',
      substantiveScope: 'broadens',
      isBroadening: true,
      content: { name: eventTypeId },
    });
    await db
      .update(eventTypes)
      .set({ currentVersionNumber: 2 })
      .where(eq(eventTypes.id, eventTypeId));
  }

  /** The feud's moves to validated, on 1 September then 5 November, and its broadening. */
  async function feudHistory(moves: readonly ('proposed' | 'withdrawn')[], broadenedAt?: Date) {
    for (const [index, from] of moves.entries()) {
      await moveToValidated(FEUD, [SEP_1, NOV_5][index] ?? NOV_5, from);
    }
    if (broadenedAt !== undefined) {
      await broaden(FEUD, broadenedAt);
    }
  }

  /** Stores the first NBA game of the player (STA-47, CL-STA-12). */
  async function knowFirstGame(player: PlayerRow, on = FIRST_GAME_ON) {
    const games = await insertLeagueSeason(db, '2024-25');
    const [gameId = 0] = games.values();
    await db.insert(playerIndicators).values({
      playerId: player.id,
      indicatorSeason: '2024-25',
      gamesPlayedThisSeason: 0,
      firstNbaGameId: gameId,
      firstNbaGameOn: on,
      computedAt: new Date(NOW),
    });
  }

  async function accept(acceptance: SupplementAcceptance) {
    return db.transaction(async (tx) => acceptSupplement(tx, acceptance));
  }

  async function requestOf(id: number) {
    const [row] = await db.select().from(backtestRequests).where(eq(backtestRequests.id, id));
    return row;
  }

  async function typesOf(id: number) {
    return db
      .select({
        eventTypeId: backtestRequestTypes.eventTypeId,
        startOn: backtestRequestTypes.periodStartOn,
        endOn: backtestRequestTypes.periodEndOn,
      })
      .from(backtestRequestTypes)
      .where(eq(backtestRequestTypes.backtestRequestId, id))
      .orderBy(asc(backtestRequestTypes.eventTypeId));
  }

  /** The journal's entries about a request, the others aside. */
  async function requestJournal() {
    return db
      .select({ key: journalEntries.messageKey, request: journalEntries.backtestRequestId })
      .from(journalEntries)
      .where(isNotNull(journalEntries.backtestRequestId));
  }

  async function requestsToDoCount() {
    const [row] = await db
      .select({ value: count() })
      .from(backtestRequests)
      .where(eq(backtestRequests.status, 'to_do'));
    return row?.value;
  }

  it('[BKT-05] [CA-BKT-06] [CL-BKT-26] proposes a validated type to the profiled players only, by name, whatever the order of import and validation, and creates nothing', async () => {
    // A's request, created after the type was validated, did not hold it.
    const { player: a } = await profile('p01', 'Zeke Marlow', { createdAt: NOV_5 });
    const { player: b } = await profile('p02', 'Abel Quinto');
    await insertPlayer(db, { source: 'p03' });
    await addType(RECORD);
    expect(await proposedSupplements(db, { eventTypeId: FEUD })).toStrictEqual([]);

    const feud = await addType(FEUD);
    await moveToValidated(FEUD, OCT_1, 'proposed');

    expect(await proposedSupplements(db, { eventTypeId: FEUD })).toStrictEqual([
      typeProposal(b, feud),
      typeProposal(a, feud),
    ]);
    expect(await requestsToDoCount()).toBe(0);
  });

  it('[BKT-05] [CA-BKT-06] [CL-BKT-25] accepting creates one supplement limited to the type over the whole career, journaled and not notified', async () => {
    const { player: a } = await profile('p01', 'Zeke Marlow');
    await knowFirstGame(a);
    const feud = await addType(FEUD);
    await moveToValidated(FEUD, OCT_1, 'proposed');

    const accepted = await accept({ proposal: 'type', eventTypeId: FEUD, playerId: a.id });

    const id = firstId(accepted);
    const request = { id, reference: 'REQ-2026-0002', created: true };
    const created = { playerId: a.id, action: 'created', request };
    expect(accepted).toStrictEqual({ ok: true, value: [created] });
    const row = await requestOf(id);
    expect(row).toMatchObject({
      kind: 'supplement',
      trigger: 'type_validated',
      triggerEventTypeId: FEUD,
      triggerImportId: null,
      status: 'to_do',
      createdOn: TODAY,
      createdAt: new Date(NOW),
    });
    expect(await typesOf(id)).toStrictEqual([
      { eventTypeId: FEUD, startOn: FIRST_GAME_ON, endOn: TODAY },
    ]);
    expect([await requestJournal(), await db.select().from(outboxFacts)]).toStrictEqual([
      [{ key: 'supplement_accepted', request: id }],
      [],
    ]);
    expect(await proposedSupplements(db, { eventTypeId: FEUD })).toStrictEqual([
      typeProposal(a, feud, { action: 'wait', request: { ...request, created: false } }),
    ]);
  });

  it.each([
    ['type_validated', ['proposed'], undefined],
    ['type_reactivated', ['proposed', 'withdrawn'], undefined],
    ['type_broadened', ['proposed', 'proposed'], NOV_5],
    ['type_reactivated', ['proposed', 'withdrawn'], OCT_1],
    ['type_broadened', [], OCT_1],
  ] as const)(
    '[BKT-05] [CL-BKT-25] gives the supplement the trigger %s, after the moves %j and the broadening',
    async (trigger, moves, broadenedAt) => {
      const { player: a } = await profile('p01', 'Zeke Marlow');
      await addType(FEUD);
      await feudHistory(moves, broadenedAt);

      const accepted = await accept({ proposal: 'type', eventTypeId: FEUD, playerId: a.id });

      const request = await requestOf(firstId(accepted));
      expect(request).toMatchObject({ trigger, triggerEventTypeId: FEUD });
    },
  );

  it('[BKT-05] [CL-BKT-05] proposes a broadened type again to players covered only under the older version, as long as the gap lasts', async () => {
    const { player: a, imported } = await profile('p01', 'Zeke Marlow');
    expect(await proposedSupplements(db, { eventTypeId: MEDIA_STORM })).toStrictEqual([]);

    await broaden(MEDIA_STORM, OCT_1);
    expect(await proposedSupplements(db, { eventTypeId: MEDIA_STORM })).toStrictEqual([
      typeProposal(a, storm),
    ]);

    await db.insert(backtestCoveragePeriods).values({
      playerId: a.id,
      eventTypeId: MEDIA_STORM,
      startOn: FIRST_GAME_ON,
      endOn: '2020-06-30',
      sheetVersionNumber: 2,
      origin: 'import',
      importId: imported.id,
      recordedAt: new Date(NOW),
    });
    expect(await proposedSupplements(db, { eventTypeId: MEDIA_STORM })).toStrictEqual([]);
  });

  it('[BKT-05] [CL-BKT-03] never proposes nor accepts a calendar-derived type', async () => {
    const { player: a } = await profile('p01', 'Zeke Marlow');
    const birthday = await insertCalendarType(db);

    expect(await proposedSupplements(db, { eventTypeId: birthday.id })).toStrictEqual([]);
    expect(await proposedSupplements(db, { playerId: a.id })).toStrictEqual([]);
    const accepted = await accept({ proposal: 'type', eventTypeId: birthday.id, playerId: a.id });
    expect(accepted).toStrictEqual({ ok: false, error: 'not_proposed' });
  });

  it('[BKT-05] [CL-JOU-05] leaves out a withdrawn player and refuses him, as an unknown one', async () => {
    const { player: w } = await profile('p01', 'Zeke Marlow');
    await addType(FEUD);
    await db
      .update(followedPlayers)
      .set({ status: 'withdrawn' })
      .where(eq(followedPlayers.id, w.id));

    expect(await proposedSupplements(db)).toStrictEqual([]);
    const refused = await accept({ proposal: 'type', eventTypeId: FEUD, playerId: w.id });
    expect(refused).toStrictEqual({ ok: false, error: 'player_withdrawn' });
    const unknown = await accept({
      proposal: 'incomplete_import',
      playerId: leaguePlayerId('p09'),
    });
    expect(unknown).toStrictEqual({ ok: false, error: 'player_not_found' });
  });

  it('[BKT-05] [BKT-07] [CL-BKT-08] [CL-BKT-26] with a request to do, offers its update when it would add the type, otherwise waits, in the order of the taxonomy', async () => {
    const { player: a, imported } = await profile('p01', 'Zeke Marlow');
    await profile('p02', 'Abel Quinto');
    const toDo = await insertRequestRow(db, { playerId: a.id, overrides: { createdAt: NOV_5 } });
    const wait: SupplementOffer = { action: 'wait', request: open(toDo) };
    const feud = await addType(FEUD);
    const record = await addType(RECORD);
    // The feud was reactivated after the request's creation; its first validation, written
    // last, came before it. The record was validated as the request was created.
    await moveToValidated(FEUD, NOV_8, 'withdrawn');
    await moveToValidated(FEUD, SEP_1, 'proposed');
    await moveToValidated(RECORD, NOV_5, 'proposed');
    // The media storm, broadened since his import, so that nothing of its plan counts any
    // more, is held by the request (C-9).
    await broaden(MEDIA_STORM, OCT_1);
    await moveToValidated(MEDIA_STORM, NOV_8, 'withdrawn');

    const uncovered = [{ eventType: ref(storm), firstUncoveredOn: null }];
    expect(await proposedSupplements(db, { playerId: a.id })).toStrictEqual([
      typeProposal(a, storm, wait),
      typeProposal(a, feud, { action: 'update', request: open(toDo) }),
      typeProposal(a, record, wait),
      { ...importProposal(a, imported.id, uncovered), offer: wait },
    ]);
    const updated = await accept({ proposal: 'type', eventTypeId: FEUD, playerId: a.id });
    const update = { playerId: a.id, action: 'update', request: open(toDo) };
    expect(updated).toStrictEqual({ ok: true, value: [update] });
    expect(await requestsToDoCount()).toBe(1);
  });

  it('[BKT-06] [CA-BKT-08] [CL-BKT-07] [BKT-15] after an incomplete import, proposes then creates a supplement from 2022-07-01 to 2026-11-11 for the planned types, those a reduction removed included, until its gaps are covered', async () => {
    const feud = await addType(FEUD);
    const record = await addType(RECORD);
    // Created on 11 November for both types, the request was brought back to the end of
    // 2021-22, the feud taken out of its prompt; its import covers the storm to that end.
    const toSeasonEnd = [MEDIA_STORM, FEUD].map((id) => covers(id, FIRST_GAME_ON, SEASON_END));
    const {
      player: a,
      request,
      imported,
    } = await profile('p01', 'Zeke Marlow', {
      planned: toSeasonEnd,
      covered: [covers(MEDIA_STORM, FIRST_GAME_ON, SEASON_END)],
      createdOn: TODAY,
    });
    await db
      .update(backtestRequestTypes)
      .set({ isRequested: false })
      .where(
        and(
          eq(backtestRequestTypes.backtestRequestId, request.id),
          eq(backtestRequestTypes.eventTypeId, FEUD),
        ),
      );
    // An earlier import, recorded after it, had covered the feud to the same day.
    const feudOnly = [covers(FEUD, FIRST_GAME_ON, SEASON_END)];
    const earlier = await insertRequestRow(db, { playerId: a.id, types: feudOnly });
    await insertImport(db, { request: earlier, covered: feudOnly, importedAt: OCT_1 });
    await knowFirstGame(a);

    expect(await proposedSupplements(db, { playerId: a.id })).toStrictEqual([
      typeProposal(a, record),
      importProposal(a, imported.id, [
        { eventType: ref(storm), firstUncoveredOn: AFTER_SEASON },
        { eventType: ref(feud), firstUncoveredOn: AFTER_SEASON },
      ]),
    ]);
    expect(await requestsToDoCount()).toBe(0);

    const id = firstId(await accept({ proposal: 'incomplete_import', playerId: a.id }));

    const supplement = await requestOf(id);
    expect(supplement).toMatchObject({
      kind: 'supplement',
      trigger: 'incomplete_import',
      triggerImportId: imported.id,
      triggerEventTypeId: null,
    });
    expect(await typesOf(id)).toStrictEqual([
      { eventTypeId: MEDIA_STORM, startOn: AFTER_SEASON, endOn: TODAY },
      { eventTypeId: FEUD, startOn: AFTER_SEASON, endOn: TODAY },
    ]);
    const filled = [covers(MEDIA_STORM, AFTER_SEASON, TODAY), covers(FEUD, AFTER_SEASON, TODAY)];
    await insertImport(db, { request: supplement ?? earlier, covered: filled });
    expect(await proposedSupplements(db, { playerId: a.id })).toStrictEqual([
      typeProposal(a, record),
    ]);
  });

  it('[BKT-06] [CL-BKT-07] measures the gaps to the end of the plan, which an update moved past its creation day', async () => {
    // Created on 2 November and updated on the 8th, A's request was imported to the 5th;
    // B's, never updated, was imported to its end.
    const { player: a, imported } = await profile('p01', 'Zeke Marlow', {
      planned: [covers(MEDIA_STORM, FIRST_GAME_ON, '2026-11-08')],
      covered: [covers(MEDIA_STORM, FIRST_GAME_ON, '2026-11-05')],
    });
    await profile('p02', 'Abel Quinto');

    expect(await proposedSupplements(db)).toStrictEqual([
      importProposal(a, imported.id, [{ eventType: ref(storm), firstUncoveredOn: '2026-11-06' }]),
    ]);
  });

  it('[BKT-06] [CL-BKT-07] leaves out a planned type no longer validated, and asks one never covered from his first NBA game while its date is unknown', async () => {
    const feud = await addType(FEUD);
    await addType(RECORD);
    const { player: a, imported } = await profile('p01', 'Zeke Marlow', {
      planned: [MEDIA_STORM, FEUD, RECORD].map((id) => covers(id, FIRST_GAME_ON, TODAY)),
      covered: [covers(MEDIA_STORM, FIRST_GAME_ON, TODAY)],
      createdOn: TODAY,
    });
    await db
      .update(eventTypes)
      .set({ status: 'withdrawn', withdrawalReasonKind: 'entered', withdrawalReason: 'Retired.' })
      .where(eq(eventTypes.id, RECORD));

    expect(await proposedSupplements(db, { playerId: a.id })).toStrictEqual([
      typeProposal(a, feud),
      importProposal(a, imported.id, [{ eventType: ref(feud), firstUncoveredOn: null }]),
    ]);
    const id = firstId(await accept({ proposal: 'incomplete_import', playerId: a.id }));
    expect(await typesOf(id)).toStrictEqual([{ eventTypeId: FEUD, startOn: null, endOn: TODAY }]);
  });

  it.each([
    ['the type', 'the import'],
    ['the import', 'the type'],
  ] as const)(
    '[CL-BKT-25] [CL-BKT-26] [BKT-07] a gap offered under the type and after the import leads to one request, accepted from %s then from %s',
    async (first, second) => {
      await addType(FEUD);
      await moveToValidated(FEUD, OCT_1, 'proposed');
      const { player: a } = await profile('p01', 'Zeke Marlow', {
        planned: [MEDIA_STORM, FEUD].map((id) => covers(id, FIRST_GAME_ON, TODAY)),
        covered: [covers(MEDIA_STORM, FIRST_GAME_ON, TODAY)],
        createdOn: TODAY,
      });
      const entries: Readonly<Record<'the type' | 'the import', SupplementAcceptance>> = {
        'the type': { proposal: 'type', eventTypeId: FEUD, playerId: a.id },
        'the import': { proposal: 'incomplete_import', playerId: a.id },
      };

      const created = await requestOf(firstId(await accept(entries[first])));
      const again = await accept(entries[second]);

      expect(created).toMatchObject({ status: 'to_do' });
      const request = created === undefined ? undefined : open(created);
      expect(again).toStrictEqual({
        ok: true,
        value: [{ playerId: a.id, action: 'wait', request }],
      });
      expect(await requestsToDoCount()).toBe(1);
    },
  );

  it('[BKT-05] [CL-BKT-25] accepting for all creates one supplement per listed player in one transaction, in their order, and gives back the request to do of the others', async () => {
    const { player: a } = await profile('p01', 'Zeke Marlow');
    const { player: b } = await profile('p02', 'Abel Quinto');
    const { player: c } = await profile('p03', 'Milo Danvers');
    await insertRequestRow(db, { playerId: c.id, overrides: { createdAt: NOV_5 } });
    await addType(FEUD);
    await moveToValidated(FEUD, OCT_1, 'proposed');
    const all: SupplementAcceptance = { proposal: 'type_for_all', eventTypeId: FEUD };

    const rolledBack = db.transaction(async (tx) => {
      await acceptSupplement(tx, all);
      tx.rollback();
    });
    await expect(rolledBack).rejects.toThrow('Rollback');
    expect(await requestsToDoCount()).toBe(1);

    const done = await accept(all);

    const outcomes = done.ok ? done.value.map((one) => `${one.playerId} ${one.action}`) : [];
    expect(outcomes).toStrictEqual([`${b.id} created`, `${c.id} wait`, `${a.id} created`]);
    const journal = await requestJournal();
    expect([await requestsToDoCount(), journal.length]).toStrictEqual([3, 2]);
    const none = await accept({ proposal: 'type_for_all', eventTypeId: MEDIA_STORM });
    expect(none).toStrictEqual({ ok: false, error: 'not_proposed' });
  });

  it('[BKT-07] [CL-BKT-26] gives back, to wait for, the request to do that another transaction wrote meanwhile, and journals nothing', async () => {
    const { player: a } = await profile('p01', 'Zeke Marlow');
    await addType(FEUD);
    // The other creation commits after this acceptance found no request to do.
    await db.execute(
      sql.raw(`create function create_elsewhere() returns trigger language plpgsql as $$
        begin
          insert into backtest_requests (reference, player_id, kind, trigger, created_on, prompt_text, prompt_produced_at)
            values ('REQ-2026-0900', '${a.id}', 'initial', 'manual_action', '${TODAY}', 'Another prompt.', now());
          return new;
        end $$`),
    );
    await db.execute(sql`create trigger create_elsewhere after insert or update on sequence_counters
      for each row execute function create_elsewhere()`);

    const accepted = await accept({ proposal: 'type', eventTypeId: FEUD, playerId: a.id });

    const elsewhere = { id: firstId(accepted), reference: 'REQ-2026-0900', created: false };
    const waited = { playerId: a.id, action: 'wait', request: elsewhere };
    expect(accepted).toStrictEqual({ ok: true, value: [waited] });
    expect(await requestOf(elsewhere.id)).toMatchObject({ playerId: a.id, kind: 'initial' });
    expect([await requestsToDoCount(), await requestJournal()]).toStrictEqual([1, []]);
  });

  it("[BKT-05] [BKT-09] refuses a supplement whose player's first NBA game comes after the acceptance day, and leaves him out of an acceptance for all", async () => {
    const { player: a } = await profile('p01', 'Zeke Marlow');
    const { player: b } = await profile('p02', 'Abel Quinto');
    await knowFirstGame(a, '2026-11-12');
    await addType(FEUD);

    const refused = await accept({ proposal: 'type', eventTypeId: FEUD, playerId: a.id });
    expect(refused).toStrictEqual({ ok: false, error: 'career_not_started' });
    const all = await accept({ proposal: 'type_for_all', eventTypeId: FEUD });
    const outcomes = all.ok ? all.value.map((one) => [one.playerId, one.action]) : all.error;
    expect(outcomes).toStrictEqual([[b.id, 'created']]);
  });

  it("[CL-BKT-10] ends the supplement's periods on the owner's day of the acceptance", async () => {
    const { player: a } = await profile('p01', 'Zeke Marlow');
    await knowFirstGame(a);
    await addType(FEUD);
    const restoreClock = installFakeClock(PARIS_MIDNIGHT_PAST);

    const id = firstId(await accept({ proposal: 'type', eventTypeId: FEUD, playerId: a.id }));

    restoreClock();
    expect(await requestOf(id)).toMatchObject({ createdOn: '2026-11-12' });
    expect(await typesOf(id)).toStrictEqual([
      { eventTypeId: FEUD, startOn: FIRST_GAME_ON, endOn: '2026-11-12' },
    ]);
  });

  it('[BKT-05] [BKT-06] reads every proposal in seven queries, writing nothing, whatever the number of players', async () => {
    await profile('p01', 'Zeke Marlow');
    await addType(FEUD);
    const forOne: string[] = [];
    recordStatements(db, forOne);
    await proposedSupplements(db);
    recordStatements(db, []);
    await profile('p02', 'Abel Quinto');
    await profile('p03', 'Milo Danvers');
    const forThree: string[] = [];
    recordStatements(db, forThree);

    const proposals = await proposedSupplements(db);

    expect(proposals).toHaveLength(3);
    expect([forOne.length, forThree.length]).toStrictEqual([7, 7]);
    expect(forThree.filter((query) => !query.startsWith('select'))).toStrictEqual([]);
  });
});
