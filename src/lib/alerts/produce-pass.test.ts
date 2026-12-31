import { asc, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  alertSheetCaveats,
  alertSheetEvents,
  alertSheetExpectedGames,
  alertSheets,
  alertSheetSections,
  alertSheetSnapshots,
  alertSheetUpdates,
  createTestDatabase,
  events,
  outboxFacts,
  teamSourceRefs,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertDetectedEvent,
  insertEventType,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertProfile,
  insertRequest,
  leaguePlayerId,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { addEvent } from './produce';
import { produceForPass } from './produce-pass';
import { sheetOfEvent } from './queries';
import { get } from './sheet-detail';

import type { Database, Transaction } from '@/lib/db';

// Sunday 8 November 2026, noon in New York: team 1 plays next on the 10th.
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const PASS_ID = '6f1c2a34-5b6d-4e7f-8a9b-0c1d2e3f4a5b';
const P01 = leaguePlayerId('p01');
const P02 = leaguePlayerId('p02');
const TRADE = 'trade-request';
const ROLE = 'role-change';
const OF_TRADE = { eventTypeId: TRADE, sheetEventTypeId: TRADE } as const;
const OF_ROLE = { eventTypeId: ROLE, sheetEventTypeId: ROLE } as const;

// The lock of the players of all the events of a call, for two of them.
const PLAYERS_LOCK =
  'select "id" from "followed_players" where "followed_players"."id" in ($1, $2) order by "followed_players"."id" asc for no key update';
// The lock that each placement takes of the row of its event's player.
const PLACEMENT_LOCK =
  'select "id" from "followed_players" where "followed_players"."id" in (select "player_id" from "events" where "events"."id" = $1) for no key update';

/** Hands `onStatement` every statement that `tx` sends from now on, right before it is sent. */
function watchStatements(
  tx: Transaction,
  onStatement: (query: string, params: readonly unknown[]) => void,
): void {
  Object.assign(tx._.session, { logger: { logQuery: onStatement } });
}

describe('producing the sheets of a detection pass', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let team1: number;

  /** Follows the invented player `source`, profiled by an import of their own. */
  async function profiled(source: 'p01' | 'p02', status: 'active' | 'paused' = 'active') {
    const playerId = leaguePlayerId(source);
    await insertPlayer(db, { source, overrides: { currentTeamId: team1, status } });
    await insertBoxScores(db, { playerId, source, season: '2026-27' });
    await insertImport(db, { request: await insertRequest(db, { playerId }) });
  }

  beforeEach(async () => {
    const restoreClock = installFakeClock(fixedClock(NOW));
    const database = await createTestDatabase();
    db = database.db;
    await insertEventType(db);
    await insertEventType(db, { id: TRADE, name: 'Trade request' });
    await insertEventType(db, { id: ROLE, name: 'Role change' });
    await insertLeagueSeason(db, '2026-27');
    const [team] = await db
      .select({ id: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, '1'));
    team1 = team?.id ?? 0;
    await profiled('p01');
    await insertProfile(db, { playerId: P01 });
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A detected media storm event at the current instant, of p01 unless said otherwise. */
  async function detected(overrides: Partial<typeof events.$inferInsert> = {}, playerId = P01) {
    const event = await insertDetectedEvent(db, { playerId, overrides });
    return event.id;
  }

  /** The outbox facts, in the order they were written. */
  async function facts() {
    const rows = await db.select().from(outboxFacts).orderBy(asc(outboxFacts.id));
    return rows.map(({ kind, lot2SubjectId, passId }) => ({ kind, lot2SubjectId, passId }));
  }

  /** Every row that a placement writes, to show that one wrote nothing. */
  const everything = async () => ({
    sheets: await db.select().from(alertSheets).orderBy(asc(alertSheets.id)),
    sections: await db.select().from(alertSheetSections).orderBy(asc(alertSheetSections.id)),
    snapshots: await db.select().from(alertSheetSnapshots).orderBy(asc(alertSheetSnapshots.id)),
    events: await db.select().from(alertSheetEvents).orderBy(asc(alertSheetEvents.id)),
    entries: await db
      .select()
      .from(alertSheetExpectedGames)
      .orderBy(asc(alertSheetExpectedGames.id)),
    caveats: await db.select().from(alertSheetCaveats).orderBy(asc(alertSheetCaveats.id)),
    updates: await db.select().from(alertSheetUpdates).orderBy(asc(alertSheetUpdates.id)),
    facts: await db.select().from(outboxFacts).orderBy(asc(outboxFacts.id)),
  });

  it('[ALE-02] [CA-ALE-01] produces the open sheet of an event that the pass recorded, its alert under the pass, with no action of the owner', async () => {
    const eventId = await detected();
    expect(await produceForPass(db, PASS_ID, [eventId])).toStrictEqual([]);
    const sheet = await sheetOfEvent(db, eventId);
    expect(sheet?.status).toBe('open');
    expect(await facts()).toStrictEqual([
      { kind: 'alert_sheet_produced', lot2SubjectId: sheet?.number, passId: PASS_ID },
    ]);
  });

  it('[ALE-03] [CL-ALE-28] places the events in ascending identifier, whatever their order, on one sheet of their game: the lowest opens it, the others join it in turn', async () => {
    await teamOneGameOn(db, '2026-11-10');
    const first = await detected();
    const second = await detected(OF_TRADE);
    const third = await detected(OF_ROLE);
    const joinings = await produceForPass(db, PASS_ID, [third, second, first]);
    const sheets = await db.select({ id: alertSheets.id }).from(alertSheets);
    expect(sheets).toHaveLength(1);
    const sheetId = sheets[0]?.id ?? 0;
    expect(joinings).toStrictEqual([
      { sheetId, eventId: second },
      { sheetId, eventId: third },
    ]);
    const read = await get(db, sheetId);
    const sections = read.ok ? read.value.sections : [];
    expect(
      sections.map(({ kind, events: held }) => [kind, held.map((event) => event.eventId)]),
    ).toStrictEqual([
      ['initial', [first]],
      ['later_event', [second]],
      ['later_event', [third]],
    ]);
    expect(await facts()).toStrictEqual([
      { kind: 'alert_sheet_produced', lot2SubjectId: sheetId, passId: PASS_ID },
    ]);
  });

  it('[ALE-03] adds nothing when the same pass runs again, an identifier given twice included', async () => {
    const first = await detected();
    const second = await detected(OF_TRADE);
    expect(await produceForPass(db, PASS_ID, [first, second])).toHaveLength(1);
    const before = await everything();
    expect(await produceForPass(db, PASS_ID, [second, first, second])).toStrictEqual([]);
    expect(await everything()).toStrictEqual(before);
  });

  it('[CL-ALE-14] returns the joining of an event that joins a sheet the player already had, here a canceled one that it reopens, its alert under the pass', async () => {
    const earlier = await detected();
    await addEvent(db, earlier);
    const produced = await sheetOfEvent(db, earlier);
    const sheetId = produced?.number ?? 0;
    await db
      .update(events)
      .set({
        detectedStatus: 'dismissed',
        dismissalReason: 'not_an_event',
        dismissedAt: new Date(NOW),
      })
      .where(eq(events.id, earlier));
    await db
      .update(alertSheets)
      .set({ status: 'canceled', cancellationReason: 'all_events_dismissed' })
      .where(eq(alertSheets.id, sheetId));
    const eventId = await detected(OF_TRADE);
    expect(await produceForPass(db, PASS_ID, [eventId])).toStrictEqual([{ sheetId, eventId }]);
    expect(await sheetOfEvent(db, eventId)).toStrictEqual({
      number: sheetId,
      status: 'open',
      cancellationReason: null,
      isLate: false,
    });
    expect(await facts()).toStrictEqual([
      { kind: 'alert_sheet_produced', lot2SubjectId: sheetId, passId: PASS_ID },
    ]);
  });

  it('[CL-ALE-09] gives no sheet to the event of a paused player, lowest of the pass, and theirs to the others', async () => {
    await profiled('p02', 'paused');
    const paused = await detected({}, P02);
    const active = await detected();
    expect(await produceForPass(db, PASS_ID, [active, paused])).toStrictEqual([]);
    expect(await sheetOfEvent(db, paused)).toBeNull();
    const sheet = await sheetOfEvent(db, active);
    expect(sheet?.status).toBe('open');
  });

  it('leaves nothing behind when the caller’s transaction rolls back, and commits when called alone', async () => {
    const eventId = await detected();
    const before = await everything();
    await expect(
      db.transaction(async (tx) => {
        await produceForPass(tx, PASS_ID, [eventId]);
        throw new Error('the caller gives up');
      }),
    ).rejects.toThrow('the caller gives up');
    expect(await everything()).toStrictEqual(before);
    await produceForPass(db, PASS_ID, [eventId]);
    const sheet = await sheetOfEvent(db, eventId);
    expect(sheet?.status).toBe('open');
  });

  it('keeps no sheet of the call when a later placement of it fails', async () => {
    const first = await detected();
    const second = await detected(OF_TRADE);
    // The database refuses the second event on a sheet, so that its placement throws.
    await db.execute(
      sql.raw(
        `alter table alert_sheet_events add constraint refused_event check (player_event_id <> ${String(second)})`,
      ),
    );
    const before = await everything();
    await expect(produceForPass(db, PASS_ID, [first, second])).rejects.toThrow(
      'alert_sheet_events',
    );
    expect(await everything()).toStrictEqual(before);
  });

  it('[ALE-02] locks the rows of the players of all its events in one statement, before any placement locks or writes a row', async () => {
    await profiled('p02');
    const ofSecond = await detected({}, P02);
    const ofFirst = await detected();
    // The event of a third player, which the call does not give: that player is not locked.
    await insertPlayer(db, { source: 'p03' });
    await detected({}, leaguePlayerId('p03'));
    const statements: { query: string; params: readonly unknown[] }[] = [];
    await db.transaction(async (tx) => {
      watchStatements(tx, (query, params) => {
        statements.push({ query, params });
      });
      await produceForPass(tx, PASS_ID, [ofFirst, ofSecond]);
    });
    const queries = statements.map(({ query }) => query);
    const locking = queries.indexOf(PLAYERS_LOCK);
    expect(queries.filter((query) => query === PLAYERS_LOCK)).toHaveLength(1);
    expect(new Set(statements[locking]?.params)).toStrictEqual(new Set([P01, P02]));
    const firstLockOrWrite = queries.findIndex((query) =>
      /for no key update$|^insert |^update |^delete /.test(query),
    );
    expect(firstLockOrWrite).toBe(locking);
    expect(queries.indexOf(PLACEMENT_LOCK)).toBeGreaterThan(locking);
    expect(queries.some((query) => query.startsWith('insert into "alert_sheets"'))).toBe(true);
  });
});
