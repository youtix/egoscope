import { and, asc, count, eq, isNotNull, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  backtestRequests,
  backtestRequestTypes,
  createTestDatabase,
  eventTypes,
  eventTypeStatusChanges,
  journalEntries,
  outboxFacts,
  parameterOverrides,
  playerIndicators,
  typeSheetVersions,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest as insertRequestRow,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { acceptSupplement } from './supplement-acceptance';
import { proposedSupplements } from './supplements';

import type {
  AcceptedSupplement,
  SupplementAcceptance,
  SupplementRefusal,
} from './supplement-acceptance';
import type { SupplementProposal } from './supplements';
import type { Database, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { EventTypeRow, LeaguePlayer, PlayerRow, RequestRow, TypePeriod } from '@/lib/testing';

// 10:00 UTC on 11 November 2026 is the 11th in Paris, the owner's zone by default.
const NOW = toEpochMs(Date.UTC(2026, 10, 11, 10, 0));
// 23:30 UTC on 11 November 2026 is 00:30 on the 12th in Paris and 18:30 on the 11th in
// New York.
const MIDNIGHT_IN_PARIS_PAST = fixedClock(toEpochMs(Date.UTC(2026, 10, 11, 23, 30)));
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

function covers(eventTypeId: string, startOn: string, endOn: string): TypePeriod {
  return { eventTypeId, startOn, endOn };
}
const ref = ({ id, name }: EventTypeRow) => ({ id, name });
const open = ({ id, reference }: RequestRow) => ({ id, reference, created: false });

/** Orders uuids as Postgres does. */
const byCodeUnits = (left: string, right: string): number => (left < right ? -1 : 1);

/** The lock of `playerCount` players' rows, as the database receives it. */
function lockOf(playerCount: number): string {
  const params = Array.from({ length: playerCount }, (_, index) => `$${String(index + 1)}`);
  return `select "id", "status" from "followed_players" where "followed_players"."id" in (${params.join(', ')}) order by "followed_players"."id" asc for share`;
}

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

/** The request that an acceptance created first, by its id; 0 when it created none. */
function firstId(accepted: Result<readonly AcceptedSupplement[], SupplementRefusal>): number {
  return accepted.ok ? (accepted.value[0]?.request.id ?? 0) : 0;
}

describe('the acceptance of a proposed supplement', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  /** A status that a type moved to validated from: none for a type born of a split. */
  type From = 'proposed' | 'withdrawn' | null;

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
  }>;

  /**
   * A profiled player: one request, created on 2 November 2026 by default and planning
   * what its import covers, the media storm from his first NBA game to that day.
   */
  async function profile(source: LeaguePlayer, displayName: string, given: Profile = {}) {
    const { createdOn = '2026-11-02' } = given;
    const covered = given.covered ?? [covers(MEDIA_STORM, FIRST_GAME_ON, createdOn)];
    const player = await insertPlayer(db, { source, overrides: { displayName } });
    const request = await insertRequestRow(db, {
      playerId: player.id,
      types: given.planned ?? covered,
      overrides: { createdOn, createdAt: SEP_1 },
    });
    const imported = await insertImport(db, { request, covered, importedAt: new Date(NOW) });
    return { player, request, imported };
  }

  async function addType(id: typeof FEUD | typeof RECORD) {
    return insertEventType(db, { id, name: NAMES[id] });
  }

  /** Validates or reactivates the feud at `at` (TAX-20, TAX-32, TAX-29). */
  async function validateFeud(at: Date, from: From) {
    await db
      .insert(eventTypeStatusChanges)
      .values({ eventTypeId: FEUD, changedAt: at, fromStatus: from, toStatus: 'validated' });
  }

  /**
   * The feud's moves to validated, on 1 September then 5 November, and its broadening
   * versions, from 2 on, the last in force (TAX-24, CL-BKT-05 rule 1).
   */
  async function feudHistory(moves: readonly From[], broadenedAt: readonly Date[]) {
    for (const [index, from] of moves.entries()) {
      await validateFeud([SEP_1, NOV_5][index] ?? NOV_5, from);
    }
    for (const [index, at] of broadenedAt.entries()) {
      const versionNumber = index + 2;
      await db.insert(typeSheetVersions).values({
        eventTypeId: FEUD,
        versionNumber,
        createdAt: at,
        kind: 'substantive_change',
        substantiveScope: 'broadens',
        isBroadening: true,
        content: { name: FEUD },
      });
      await db
        .update(eventTypes)
        .set({ currentVersionNumber: versionNumber })
        .where(eq(eventTypes.id, FEUD));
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

  it('[BKT-05] [CA-BKT-06] [CL-BKT-25] accepting creates one supplement limited to the type over the whole career, journaled and not notified', async () => {
    const { player: a } = await profile('p01', 'Zeke Marlow');
    await knowFirstGame(a);
    const feud = await addType(FEUD);
    await validateFeud(OCT_1, 'proposed');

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
    const waiting: SupplementProposal = {
      player: { id: a.id, displayName: 'Zeke Marlow' },
      offer: { action: 'wait', request: { ...request, created: false } },
      proposal: 'type',
      eventType: ref(feud),
    };
    expect(await proposedSupplements(db, { eventTypeId: FEUD })).toStrictEqual([waiting]);
  });

  it.each([
    ['type_validated', ['proposed'], []],
    ['type_validated', [null], []],
    ['type_reactivated', ['proposed', 'withdrawn'], []],
    ['type_broadened', ['proposed', 'proposed'], [NOV_5]],
    ['type_reactivated', ['proposed', 'withdrawn'], [OCT_1]],
    ['type_broadened', [], [OCT_1]],
    ['type_broadened', ['proposed', 'withdrawn'], [OCT_1, NOV_8]],
  ] as const)(
    '[BKT-05] [CL-BKT-25] gives the supplement the trigger %s, after the moves from %j and the broadenings %j',
    async (trigger, moves, broadenedAt) => {
      const { player: a } = await profile('p01', 'Zeke Marlow');
      await addType(FEUD);
      await feudHistory(moves, broadenedAt);

      const accepted = await accept({ proposal: 'type', eventTypeId: FEUD, playerId: a.id });

      const request = await requestOf(firstId(accepted));
      expect(request).toMatchObject({ trigger, triggerEventTypeId: FEUD });
    },
  );

  it('[BKT-06] [CA-BKT-08] [CL-BKT-07] [BKT-15] after an incomplete import, proposes then creates a supplement from 2022-07-01 to 2026-11-11 for the planned types, those a reduction removed included, until its gaps are covered', async () => {
    const feud = await addType(FEUD);
    await addType(RECORD);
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

    const proposals = await proposedSupplements(db, { playerId: a.id });
    expect(proposals.filter((one) => one.proposal === 'incomplete_import')).toStrictEqual([
      {
        player: { id: a.id, displayName: 'Zeke Marlow' },
        offer: { action: 'create' },
        proposal: 'incomplete_import',
        importId: imported.id,
        types: [
          { eventType: ref(storm), firstUncoveredOn: AFTER_SEASON },
          { eventType: ref(feud), firstUncoveredOn: AFTER_SEASON },
        ],
      },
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
    const after = await proposedSupplements(db, { playerId: a.id });
    expect(after.map((one) => one.proposal)).toStrictEqual(['type']);
  });

  it('[BKT-06] [CL-BKT-07] lists, after an incomplete import, exactly the types that its acceptance creates: every planned type with a day uncovered up to the acceptance day', async () => {
    const feud = await addType(FEUD);
    // Created on 2 November, the request's answer left the storm after 2021-22 and
    // covered the feud to its end; the owner accepts on the 11th.
    const toCreation = [MEDIA_STORM, FEUD].map((id) => covers(id, FIRST_GAME_ON, '2026-11-02'));
    const { player: a, imported } = await profile('p01', 'Zeke Marlow', {
      planned: toCreation,
      covered: [
        covers(MEDIA_STORM, FIRST_GAME_ON, SEASON_END),
        covers(FEUD, FIRST_GAME_ON, '2026-11-02'),
      ],
    });
    await knowFirstGame(a);

    const listed = await proposedSupplements(db, { playerId: a.id });
    const id = firstId(await accept({ proposal: 'incomplete_import', playerId: a.id }));

    expect(listed).toStrictEqual([
      {
        player: { id: a.id, displayName: 'Zeke Marlow' },
        offer: { action: 'create' },
        proposal: 'incomplete_import',
        importId: imported.id,
        types: [
          { eventType: ref(storm), firstUncoveredOn: AFTER_SEASON },
          { eventType: ref(feud), firstUncoveredOn: '2026-11-03' },
        ],
      },
    ]);
    expect(await typesOf(id)).toStrictEqual([
      { eventTypeId: MEDIA_STORM, startOn: AFTER_SEASON, endOn: TODAY },
      { eventTypeId: FEUD, startOn: '2026-11-03', endOn: TODAY },
    ]);
  });

  it.each([
    ['the type', 'the import'],
    ['the import', 'the type'],
  ] as const)(
    '[CL-BKT-25] [CL-BKT-26] [BKT-07] a gap offered under the type and after the import leads to one request, accepted from %s then from %s',
    async (first, second) => {
      await addType(FEUD);
      await validateFeud(OCT_1, 'proposed');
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
    await validateFeud(OCT_1, 'proposed');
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

  /** The statements that an acceptance sends inside its transaction. */
  async function statementsOf(acceptance: SupplementAcceptance) {
    const statements: Statement[] = [];
    await db.transaction(async (tx) => {
      recordStatements(tx, statements);
      await acceptSupplement(tx, acceptance);
    });
    return statements;
  }

  it('[JOU-19] [CL-JOU-05] locks the player’s row first when it accepts his supplement, and takes no second lock', async () => {
    const { player: a } = await profile('p01', 'Zeke Marlow');
    await addType(FEUD);

    const statements = await statementsOf({ proposal: 'type', eventTypeId: FEUD, playerId: a.id });

    const lock = { query: lockOf(1), params: [a.id] };
    const locks = statements.filter(({ query }) => query.endsWith(' for share'));
    expect([statements[0], locks]).toStrictEqual([lock, [lock]]);
  });

  it('[JOU-19] locks the rows of every chosen player, in ascending id, before it creates the first supplement for all', async () => {
    const { player: a } = await profile('p01', 'Zeke Marlow');
    const { player: b } = await profile('p02', 'Abel Quinto');
    await addType(FEUD);

    const statements = await statementsOf({ proposal: 'type_for_all', eventTypeId: FEUD });

    const lockAt = statements.findIndex(({ query }) => query.endsWith(' for share'));
    const insertAt = statements.findIndex(({ query }) =>
      query.startsWith('insert into "backtest_requests"'),
    );
    const lock = {
      query: lockOf(2),
      params: [a.id, b.id].toSorted(byCodeUnits),
    };
    expect([statements[lockAt], lockAt < insertAt]).toStrictEqual([lock, true]);
  });

  it.each([
    ['withdrawn', false],
    ['withdrawn, then deleted,', true],
  ])(
    '[JOU-19] [CL-JOU-05] leaves out of an acceptance for all a listed player %s since the proposals were read',
    async (_, deleted) => {
      const { player: a } = await profile('p01', 'Zeke Marlow');
      const { player: b } = await profile('p02', 'Abel Quinto');
      await addType(FEUD);
      await validateFeud(OCT_1, 'proposed');
      // His withdrawal, and his deletion, commit after the proposals read him active: a policy
      // plays them at the last read of the proposals, that of the types' validations. A player
      // whom the lock no longer finds is left out too, or his insert would break a foreign key.
      await db.execute(sql`create role lock_watcher`);
      await db.execute(sql`grant usage on schema public to lock_watcher`);
      await db.execute(sql`grant all on all tables in schema public to lock_watcher`);
      await db.execute(sql`grant all on all sequences in schema public to lock_watcher`);
      await db.execute(
        sql.raw(`create function withdraw_elsewhere() returns boolean language plpgsql as $$
        begin
          update followed_players set status = 'withdrawn', row_version = row_version + 1
            where id = '${b.id}' and status <> 'withdrawn';
          ${deleted ? `delete from followed_players where id = '${b.id}';` : ''}
          return true;
        end $$`),
      );
      await db.execute(sql`alter table event_type_status_changes enable row level security`);
      await db.execute(
        sql`create policy withdrawn_elsewhere on event_type_status_changes using (withdraw_elsewhere())`,
      );

      const accepted = await db.transaction(async (tx) => {
        await tx.execute(sql`set local role lock_watcher`);
        return acceptSupplement(tx, { proposal: 'type_for_all', eventTypeId: FEUD });
      });

      const outcomes = accepted.ok ? accepted.value.map((one) => [one.playerId, one.action]) : [];
      expect(outcomes).toStrictEqual([[a.id, 'created']]);
      const toDo = await db
        .select({ playerId: backtestRequests.playerId, kind: backtestRequests.kind })
        .from(backtestRequests)
        .where(eq(backtestRequests.status, 'to_do'));
      expect(toDo).toStrictEqual([{ playerId: a.id, kind: 'supplement' }]);
    },
  );

  it.each([
    ['Europe/Paris', '2026-11-12'],
    ['America/New_York', TODAY],
  ])(
    "[CL-BKT-10] ends the supplement's periods on the owner's day of the acceptance, in his zone %s",
    async (timeZone, day) => {
      const { player: a } = await profile('p01', 'Zeke Marlow');
      await knowFirstGame(a);
      await addType(FEUD);
      await db
        .insert(parameterOverrides)
        .values({ parameterKey: 'display.timeZone', value: timeZone });
      const restoreClock = installFakeClock(MIDNIGHT_IN_PARIS_PAST);

      const id = firstId(await accept({ proposal: 'type', eventTypeId: FEUD, playerId: a.id }));

      restoreClock();
      expect(await requestOf(id)).toMatchObject({ createdOn: day });
      expect(await typesOf(id)).toStrictEqual([
        { eventTypeId: FEUD, startOn: FIRST_GAME_ON, endOn: day },
      ]);
    },
  );
});
