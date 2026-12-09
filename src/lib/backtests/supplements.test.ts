import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  backtestCoveragePeriods,
  backtestRequests,
  backtestRequestTypes,
  createTestDatabase,
  eventTypes,
  eventTypeStatusChanges,
  followedPlayers,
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

import { acceptSupplement } from './supplement-acceptance';
import { proposedSupplements } from './supplements';

import type { SupplementAcceptance } from './supplement-acceptance';
import type { SupplementOffer, SupplementProposal, UncoveredType } from './supplements';
import type { Database } from '@/lib/db';
import type { EventTypeRow, LeaguePlayer, PlayerRow, RequestRow, TypePeriod } from '@/lib/testing';

// 10:00 UTC on 11 November 2026 is the 11th in Paris, the owner's zone by default.
const NOW = toEpochMs(Date.UTC(2026, 10, 11, 10, 0));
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

  /** Gives the media storm a broadening version 2 on 1 October, in force (TAX-24, CL-BKT-05 rule 1). */
  async function broadenStorm() {
    await db.insert(typeSheetVersions).values({
      eventTypeId: MEDIA_STORM,
      versionNumber: 2,
      createdAt: OCT_1,
      kind: 'substantive_change',
      substantiveScope: 'broadens',
      isBroadening: true,
      content: { name: MEDIA_STORM },
    });
    await db
      .update(eventTypes)
      .set({ currentVersionNumber: 2 })
      .where(eq(eventTypes.id, MEDIA_STORM));
  }

  /** Stores the first NBA game of the player (STA-47, CL-STA-12). */
  async function knowFirstGame(player: PlayerRow) {
    const games = await insertLeagueSeason(db, '2024-25');
    const [gameId = 0] = games.values();
    await db.insert(playerIndicators).values({
      playerId: player.id,
      indicatorSeason: '2024-25',
      gamesPlayedThisSeason: 0,
      firstNbaGameId: gameId,
      firstNbaGameOn: FIRST_GAME_ON,
      computedAt: new Date(NOW),
    });
  }

  async function accept(acceptance: SupplementAcceptance) {
    return db.transaction(async (tx) => acceptSupplement(tx, acceptance));
  }

  async function requestsToDo(player?: PlayerRow) {
    const toDo = eq(backtestRequests.status, 'to_do');
    return db
      .select()
      .from(backtestRequests)
      .where(player === undefined ? toDo : and(toDo, eq(backtestRequests.playerId, player.id)));
  }

  it('[BKT-05] [CA-BKT-06] [CL-BKT-26] proposes a validated type to the profiled players whose coverage lacks it, by name, whatever the order of import and validation, and creates nothing', async () => {
    // A's request, created after the type was validated, did not hold it.
    const { player: a } = await profile('p01', 'Zeke Marlow', { createdAt: NOV_5 });
    const { player: b } = await profile('p02', 'Abel Quinto');
    await insertPlayer(db, { source: 'p03' });
    await addType(RECORD);
    expect(await proposedSupplements(db, { eventTypeId: FEUD })).toStrictEqual([]);

    const feud = await addType(FEUD);
    await moveToValidated(FEUD, OCT_1, 'proposed');
    // D's import covered the feud, which A's and B's coverage lacks.
    await profile('p04', 'Nico Ferrand', {
      covered: [MEDIA_STORM, FEUD].map((id) => covers(id, FIRST_GAME_ON, '2026-11-02')),
    });

    expect(await proposedSupplements(db, { eventTypeId: FEUD })).toStrictEqual([
      typeProposal(b, feud),
      typeProposal(a, feud),
    ]);
    expect(await requestsToDo()).toStrictEqual([]);
  });

  it('[BKT-05] [CL-BKT-05] proposes a broadened type again to players covered only under the older version, as long as the gap lasts', async () => {
    const { player: a, imported } = await profile('p01', 'Zeke Marlow');
    expect(await proposedSupplements(db, { eventTypeId: MEDIA_STORM })).toStrictEqual([]);

    await broadenStorm();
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

  it('[BKT-05] [BKT-07] [CL-BKT-08] [CL-BKT-26] with a request to do, offers its update when it would add a type of the proposal, otherwise waits, in the order of the taxonomy', async () => {
    const feud = await addType(FEUD);
    const record = await addType(RECORD);
    // A's import planned the feud and covered the storm only; B's covered both.
    const stormAndFeud = [MEDIA_STORM, FEUD].map((id) => covers(id, FIRST_GAME_ON, '2026-11-02'));
    const { player: a, imported } = await profile('p01', 'Zeke Marlow', {
      planned: stormAndFeud,
    });
    await profile('p02', 'Abel Quinto', { covered: stormAndFeud });
    // His request to do plans the storm alone.
    const toDo = await insertRequestRow(db, { playerId: a.id, overrides: { createdAt: NOV_5 } });
    const wait: SupplementOffer = { action: 'wait', request: open(toDo) };
    const update: SupplementOffer = { action: 'update', request: open(toDo) };
    // The feud was reactivated after the request's creation; its first validation, written
    // last, came before it. The record was validated as the request was created.
    await moveToValidated(FEUD, NOV_8, 'withdrawn');
    await moveToValidated(FEUD, SEP_1, 'proposed');
    await moveToValidated(RECORD, NOV_5, 'proposed');
    // The media storm, broadened since his import, so that nothing of its plan counts any
    // more, is held by the request (C-9).
    await broadenStorm();
    await moveToValidated(MEDIA_STORM, NOV_8, 'withdrawn');

    const uncovered = [storm, feud].map((type) => ({
      eventType: ref(type),
      firstUncoveredOn: null,
    }));
    expect(await proposedSupplements(db, { playerId: a.id })).toStrictEqual([
      typeProposal(a, storm, wait),
      typeProposal(a, feud, update),
      typeProposal(a, record, wait),
      { ...importProposal(a, imported.id, uncovered), offer: update },
    ]);
    const updated = await accept({ proposal: 'type', eventTypeId: FEUD, playerId: a.id });
    expect(updated).toStrictEqual({ ok: true, value: [{ playerId: a.id, ...update }] });
    expect(await requestsToDo()).toHaveLength(1);
  });

  it('[BKT-06] [BKT-15] [CL-BKT-07] [CL-BKT-26] keeps proposing what an import left uncovered while another request is to do, then imported, until its gap is covered', async () => {
    const feud = await addType(FEUD);
    await moveToValidated(FEUD, OCT_1, 'proposed');
    // Created on 11 November for the storm, the request was imported to the end of 2021-22.
    const { player: a, imported } = await profile('p01', 'Zeke Marlow', {
      covered: [covers(MEDIA_STORM, FIRST_GAME_ON, SEASON_END)],
      createdOn: TODAY,
    });
    await knowFirstGame(a);
    const stormGap = importProposal(a, imported.id, [
      { eventType: ref(storm), firstUncoveredOn: AFTER_SEASON },
    ]);
    expect(await proposedSupplements(db, { playerId: a.id })).toStrictEqual([
      typeProposal(a, feud),
      stormGap,
    ]);

    await accept({ proposal: 'type', eventTypeId: FEUD, playerId: a.id });
    const [feudSupplement = expect.unreachable('No supplement was created.')] =
      await requestsToDo(a);
    const wait: SupplementOffer = { action: 'wait', request: open(feudSupplement) };
    expect(await proposedSupplements(db, { playerId: a.id })).toStrictEqual([
      typeProposal(a, feud, wait),
      { ...stormGap, offer: wait },
    ]);

    await insertImport(db, {
      request: feudSupplement,
      covered: [covers(FEUD, FIRST_GAME_ON, TODAY)],
    });
    expect(await proposedSupplements(db, { playerId: a.id })).toStrictEqual([stormGap]);

    const filled = await insertRequestRow(db, { playerId: a.id, overrides: { createdOn: TODAY } });
    await insertImport(db, {
      request: filled,
      covered: [covers(MEDIA_STORM, AFTER_SEASON, TODAY)],
    });
    expect(await proposedSupplements(db, { playerId: a.id })).toStrictEqual([]);
  });

  it('[BKT-06] [CL-BKT-07] measures the gaps of each import to the end of its plan, which an update moved past its creation day, its last day included, gathers them under the latest, and offers nothing while no day is uncovered up to today', async () => {
    const feud = await addType(FEUD);
    // Created on 2 November and updated on the 8th, A's request was imported to the 7th;
    // B's, never updated, was imported to its end.
    const { player: a, imported } = await profile('p01', 'Zeke Marlow', {
      planned: [covers(MEDIA_STORM, FIRST_GAME_ON, '2026-11-08')],
      covered: [covers(MEDIA_STORM, FIRST_GAME_ON, '2026-11-07')],
    });
    await profile('p02', 'Abel Quinto');
    // An earlier import of A's, of a request for the feud, stopped at the end of 2021-22.
    const feudToSeasonEnd = [covers(FEUD, FIRST_GAME_ON, SEASON_END)];
    const earlier = await insertRequestRow(db, { playerId: a.id, types: feudToSeasonEnd });
    await insertImport(db, { request: earlier, covered: feudToSeasonEnd, importedAt: OCT_1 });
    // C's request, created on the 12th in a zone ahead of the owner's, has no day left
    // uncovered up to his today, the 11th.
    await profile('p03', 'Milo Danvers', {
      planned: [covers(MEDIA_STORM, FIRST_GAME_ON, '2026-11-12')],
      covered: [covers(MEDIA_STORM, FIRST_GAME_ON, TODAY)],
      createdOn: '2026-11-12',
    });

    const proposals = await proposedSupplements(db);
    expect(proposals.filter((one) => one.proposal === 'incomplete_import')).toStrictEqual([
      importProposal(a, imported.id, [
        { eventType: ref(storm), firstUncoveredOn: '2026-11-08' },
        { eventType: ref(feud), firstUncoveredOn: AFTER_SEASON },
      ]),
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
    await accept({ proposal: 'incomplete_import', playerId: a.id });
    const [supplement] = await requestsToDo(a);
    const types = await db
      .select({
        id: backtestRequestTypes.eventTypeId,
        startOn: backtestRequestTypes.periodStartOn,
        endOn: backtestRequestTypes.periodEndOn,
      })
      .from(backtestRequestTypes)
      .where(eq(backtestRequestTypes.backtestRequestId, supplement?.id ?? 0));
    expect(types).toStrictEqual([{ id: FEUD, startOn: null, endOn: TODAY }]);
  });

  it('[BKT-05] [BKT-06] reads every proposal in eight queries, writing nothing, whatever the number of players', async () => {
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
    expect([forOne.length, forThree.length]).toStrictEqual([8, 8]);
    expect(forThree.filter((query) => !query.startsWith('select'))).toStrictEqual([]);
  });
});
