import { asc, eq } from 'drizzle-orm';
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
  followedPlayers,
  generalTrends,
  outboxFacts,
  playerTeamChanges,
  sensitivityProfiles,
  teamSourceRefs,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertCalendarCase,
  insertDetectedEvent,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertProfile,
  insertRequest,
  insertTrend,
  leaguePlayerId,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { addEvent, placeSheetEvent } from './produce';
import { get } from './sheet-detail';

import type { PlacementTrigger } from './produce-facts';
import type { AlertSheetDetail } from './sheet-detail';
import type { Database, Transaction } from '@/lib/db';

// Sunday 8 November 2026, noon in New York: team 1 plays next on the 10th, then the 13th.
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const COMPUTED_AT = new Date(Date.UTC(2026, 10, 7, 9, 0));
const PASS_ID = '6f1c2a34-5b6d-4e7f-8a9b-0c1d2e3f4a5b';
const PASS: PlacementTrigger = { kind: 'pass', passId: PASS_ID };
const P01 = leaguePlayerId('p01');
const WITHDRAWN_TYPE = 'withdrawn-rumor';
const PROPOSED_TYPE = 'proposed-rumor';
const B_CONFIDENCE = 86;
// Worked example 09, sheet A: the profile +0.83 on 7 valid cases, the trend +0.18 on 61.
const PROFILE_A = {
  eventCount: 9,
  caseCount: 9,
  validCount: 7,
  historicalValidCount: 5,
  trackedValidCount: 2,
  excludedCount: 2,
  awaitingCount: 0,
  notMeasurableCount: 0,
  groupedEventCount: 0,
  meanGap: 0.83,
  gapDispersion: 0.97,
  rangeLow: 0.07,
  rangeHigh: 1.59,
  verdictLevel: 'possible',
  verdictDirection: 'increase',
  isFragile: false,
  profileConfidence: 'low',
  validCaseThreshold: 5,
  computedAt: COMPUTED_AT,
} as const;
const TREND_A = {
  ...PROFILE_A,
  eventCount: 61,
  caseCount: 61,
  validCount: 61,
  historicalValidCount: 50,
  trackedValidCount: 11,
  excludedCount: 0,
  meanGap: 0.18,
  gapDispersion: 1.02,
  rangeLow: -0.08,
  rangeHigh: 0.44,
  verdictLevel: 'inconclusive',
  verdictDirection: null,
  profileConfidence: 'medium',
  distinctPlayerCount: 17,
  topContributorValidCount: 9,
} as const;

// The values that sheet A's section shows of its profile and its trend (ALE-09, ALE-11).
const PROFILE_SNAPSHOT_A = {
  meanGap: 0.83,
  rangeLow: 0.07,
  rangeHigh: 1.59,
  validCount: 7,
  historicalCount: 5,
  trackedCount: 2,
  excludedCount: 2,
  playerCount: null,
  verdictLevel: 'possible',
  verdictDirection: 'increase',
  profileConfidence: 'low',
  fragile: false,
  validCaseThreshold: 5,
  computedAt: COMPUTED_AT.getTime(),
};
const TREND_SNAPSHOT_A = {
  meanGap: 0.18,
  rangeLow: -0.08,
  rangeHigh: 0.44,
  validCount: 61,
  historicalCount: null,
  trackedCount: null,
  excludedCount: null,
  playerCount: 17,
  verdictLevel: 'inconclusive',
  verdictDirection: null,
  profileConfidence: 'medium',
  fragile: null,
  validCaseThreshold: null,
  computedAt: COMPUTED_AT.getTime(),
};

// The lock of the row of an event's player, as the database receives it.
const PLAYER_LOCK =
  'select "id" from "followed_players" where "followed_players"."id" in (select "player_id" from "events" where "events"."id" = $1) for no key update';

/** Hands `onStatement` every statement that `tx` sends from now on, right before it is sent. */
function watchStatements(
  tx: Transaction,
  onStatement: (query: string, params: readonly unknown[]) => void,
): void {
  Object.assign(tx._.session, { logger: { logQuery: onStatement } });
}

/** The first section of `sheet`, which every produced sheet has. */
function firstSectionOf(sheet: AlertSheetDetail) {
  const [section] = sheet.sections;
  if (section === undefined) {
    throw new Error(`sheet ${String(sheet.number)} has no section`);
  }
  return section;
}

describe('placing an event on an alert sheet', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let team1: number;
  let importId: number;

  beforeEach(async () => {
    const restoreClock = installFakeClock(fixedClock(NOW));
    const database = await createTestDatabase();
    db = database.db;
    await insertEventType(db);
    await insertEventType(db, {
      id: WITHDRAWN_TYPE,
      name: 'Withdrawn rumor',
      status: 'withdrawn',
      withdrawalReasonKind: 'entered',
      withdrawalReason: 'Covered by another type.',
    });
    await insertLeagueSeason(db, '2026-27');
    const [team] = await db
      .select({ id: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, '1'));
    team1 = team?.id ?? 0;
    await insertPlayer(db, { overrides: { currentTeamId: team1 } });
    await insertBoxScores(db, { playerId: P01, source: 'p01', season: '2026-27' });
    ({ id: importId } = await insertImport(db, {
      request: await insertRequest(db, { playerId: P01 }),
    }));
    await insertProfile(db, { playerId: P01 });
    await db
      .update(sensitivityProfiles)
      .set(PROFILE_A)
      .where(eq(sensitivityProfiles.playerId, P01));
    const trend = await insertTrend(db);
    await db.update(generalTrends).set(TREND_A).where(eq(generalTrends.id, trend.id));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A detected media storm event of the player, at the current instant unless `overrides` says otherwise. */
  async function detected(overrides: Partial<typeof events.$inferInsert> = {}) {
    const event = await insertDetectedEvent(db, {
      playerId: P01,
      overrides: { detectionConfidence: B_CONFIDENCE, ...overrides },
    });
    return event.id;
  }

  const place = async (eventId: number, trigger: PlacementTrigger = PASS) =>
    db.transaction(async (tx) => placeSheetEvent(tx, eventId, trigger));

  /** The sheet `sheetId` as its screen reads it. */
  async function sheetOf(sheetId: number) {
    const read = await get(db, sheetId);
    if (!read.ok) {
      throw new Error(`sheet ${String(sheetId)} not found`);
    }
    return read.value;
  }

  /** The outbox facts, in the order they were written. */
  async function facts() {
    const rows = await db.select().from(outboxFacts).orderBy(asc(outboxFacts.id));
    return rows.map(({ kind, lot2SubjectId, passId }) => ({ kind, lot2SubjectId, passId }));
  }

  /** The only sheet, as its screen reads it. */
  async function onlySheet() {
    const [row] = await db.select({ id: alertSheets.id }).from(alertSheets);
    return sheetOf(row?.id ?? 0);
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

  it('[ALE-01] [ALE-09] [CA-ALE-04] produces the sheet of a detected event of a profiled, active player, its frozen values those of the profile and the trend read with it', async () => {
    const eventId = await detected();
    expect(await addEvent(db, eventId, PASS_ID)).toStrictEqual([]);
    const sheet = await onlySheet();
    const section = firstSectionOf(sheet);
    expect([
      sheet.status,
      sheet.producedAt,
      sheet.isLate,
      sheet.teamAtProduction?.id,
    ]).toStrictEqual(['open', NOW, false, team1]);
    expect([
      section.kind,
      section.profileState,
      section.frozenAt,
      section.profileChangedSinceIssue,
      section.events.length,
    ]).toStrictEqual(['initial', 'frozen', NOW, false, 1]);
    expect(section.profile).toMatchObject(PROFILE_SNAPSHOT_A);
    expect(section.trend).toMatchObject(TREND_SNAPSHOT_A);
  });

  it('[ALE-06] [ALE-15] [ALE-16] [TEL-18] records the expected game at the production instant, writes the caveats and emits the alert under the pass', async () => {
    const nov10 = await teamOneGameOn(db, '2026-11-10');
    await addEvent(db, await detected(), PASS_ID);
    const sheet = await onlySheet();
    expect(
      sheet.expectedGames.map(({ state, gameId, recordedAt, passedGameId }) => [
        state,
        gameId,
        recordedAt,
        passedGameId,
      ]),
    ).toStrictEqual([['current', nov10.gameId, sheet.producedAt, null]]);
    expect(sheet.caveats.map((caveat) => caveat.kind)).toStrictEqual([
      'small_sample',
      'effect_direction',
    ]);
    expect(await facts()).toStrictEqual([
      { kind: 'alert_sheet_produced', lot2SubjectId: sheet.number, passId: PASS_ID },
    ]);
    const [placed] = await db.select().from(alertSheetEvents);
    expect(placed?.detectionConfidenceAtIssue).toBe(B_CONFIDENCE);
  });

  it('[TEL-18] [CL-ALE-09] emits no fact after the owner’s action, addEvent without a pass, and one with no pass after an import', async () => {
    const owner = await detected();
    expect(await addEvent(db, owner)).toStrictEqual([]);
    const sheet = await onlySheet();
    expect(sheet.status).toBe('open');
    expect(await facts()).toStrictEqual([]);
    const nov10 = await teamOneGameOn(db, '2026-11-10');
    const imported = await detected({ referenceAt: new Date(nov10.scheduledStartAt + 1) });
    const placement = await place(imported, { kind: 'import' });
    expect(placement.kind).toBe('produced');
    const sheetId = placement.kind === 'produced' ? placement.sheetId : 0;
    expect(await facts()).toStrictEqual([
      { kind: 'alert_sheet_produced', lot2SubjectId: sheetId, passId: null },
    ]);
  });

  it('[CA-ALE-17] [ALE-01] gives no sheet to a paused or withdrawn player, whatever the origin of his event', async () => {
    const eventId = await detected();
    const nov13 = await teamOneGameOn(db, '2026-11-13');
    const calendar = await insertCalendarCase(db, {
      playerId: P01,
      derivedGameId: nov13.gameId,
      createdAt: NOW,
    });
    const placements = [];
    for (const status of ['paused', 'withdrawn'] as const) {
      await db.update(followedPlayers).set({ status }).where(eq(followedPlayers.id, P01));
      placements.push(await place(eventId), await place(calendar.event.id));
    }
    const refused = { kind: 'not_placed', reason: 'player_not_active' };
    expect(placements).toStrictEqual([refused, refused, refused, refused]);
    const { sheets } = await everything();
    expect(sheets).toStrictEqual([]);
  });

  it('[ALE-04] [CL-ALE-13] gives no sheet to a detected event of an unprofiled player, but one to his upcoming calendar-derived event', async () => {
    await insertPlayer(db, { source: 'p02', overrides: { currentTeamId: team1 } });
    const unprofiled = leaguePlayerId('p02');
    await db.insert(playerTeamChanges).values({
      playerId: unprofiled,
      changedAt: COMPUTED_AT,
      previousTeamId: null,
      newTeamId: team1,
      origin: 'entered',
    });
    const { id: eventId } = await insertDetectedEvent(db, { playerId: unprofiled });
    expect(await place(eventId)).toStrictEqual({
      kind: 'not_placed',
      reason: 'player_not_profiled',
    });
    const nov13 = await teamOneGameOn(db, '2026-11-13');
    const calendar = await insertCalendarCase(db, {
      playerId: unprofiled,
      derivedGameId: nov13.gameId,
      createdAt: NOW,
    });
    const placement = await place(calendar.event.id);
    expect(placement.kind).toBe('produced');
    const sheet = await sheetOf(placement.kind === 'produced' ? placement.sheetId : 0);
    const [entry] = sheet.expectedGames;
    expect([sheet.player.id, entry?.gameId, entry?.passedGameId]).toStrictEqual([
      unprofiled,
      nov13.gameId,
      null,
    ]);
    const [placed] = await db.select().from(alertSheetEvents);
    expect(placed?.detectionConfidenceAtIssue).toBeNull();
  });

  it('[ALE-01] gives no sheet to a dismissed event, an event of a type not validated, a historical event or no event', async () => {
    const dismissed = await detected({
      detectedStatus: 'dismissed',
      dismissalReason: 'not_an_event',
      dismissedAt: new Date(NOW),
    });
    const withdrawn = await detected({
      eventTypeId: WITHDRAWN_TYPE,
      sheetEventTypeId: WITHDRAWN_TYPE,
    });
    await insertEventType(db, { id: PROPOSED_TYPE, name: 'Proposed rumor', status: 'proposed' });
    const proposed = await detected({ eventTypeId: PROPOSED_TYPE });
    const { id: historical } = await insertHistoricalEvent(db, {
      playerId: P01,
      originImportId: importId,
    });
    expect([
      await place(dismissed),
      await place(withdrawn),
      await place(proposed),
      await place(historical),
      await place(999_999),
    ]).toStrictEqual([
      { kind: 'not_placed', reason: 'event_dismissed' },
      { kind: 'not_placed', reason: 'type_not_validated' },
      { kind: 'not_placed', reason: 'type_not_validated' },
      { kind: 'not_placed', reason: 'historical_event' },
      { kind: 'not_placed', reason: 'event_not_found' },
    ]);
    const { sheets } = await everything();
    expect(sheets).toStrictEqual([]);
  });

  it('[ALE-01] [ALE-03] locks the row of the player before it reads or writes anything else', async () => {
    const eventId = await detected();
    const statements: { query: string; params: readonly unknown[] }[] = [];
    const placement = await db.transaction(async (tx) => {
      watchStatements(tx, (query, params) => {
        statements.push({ query, params });
      });
      return placeSheetEvent(tx, eventId, PASS);
    });
    expect(placement.kind).toBe('produced');
    expect(statements[0]).toStrictEqual({ query: PLAYER_LOCK, params: [eventId] });
    expect(statements.some(({ query }) => query.startsWith('insert into "alert_sheets"'))).toBe(
      true,
    );
  });

  it('[ALE-01] gives nothing to an event dismissed while its placement waits for the lock of the player', async () => {
    const eventId = await detected();
    const before = await everything();
    const dismissals: Promise<unknown>[] = [];
    const placement = await db.transaction(async (tx) => {
      watchStatements(tx, (query) => {
        if (query !== PLAYER_LOCK) {
          return;
        }
        const dismissal = tx
          .update(events)
          .set({
            detectedStatus: 'dismissed',
            dismissalReason: 'not_an_event',
            dismissedAt: new Date(NOW),
          })
          .where(eq(events.id, eventId));
        dismissals.push(dismissal.execute());
      });
      const answer = await placeSheetEvent(tx, eventId, PASS);
      await Promise.all(dismissals);
      return answer;
    });
    expect(dismissals).toHaveLength(1);
    expect(placement).toStrictEqual({ kind: 'not_placed', reason: 'event_dismissed' });
    expect(await everything()).toStrictEqual(before);
  });

  it('[ALE-20] [ALE-03] changes nothing when the event is already on a sheet', async () => {
    const eventId = await detected();
    const produced = await place(eventId);
    const before = await everything();
    const again = await place(eventId);
    expect(again).toStrictEqual({
      kind: 'already_placed',
      sheetId: produced.kind === 'produced' ? produced.sheetId : 0,
    });
    expect(await everything()).toStrictEqual(before);
    expect(await addEvent(db, eventId, PASS_ID)).toStrictEqual([]);
  });

  it('[CA-ALE-10] [CL-ALE-13] [ALE-20] joins a calendar-derived event to the sheet of its derived game, not to his sheet of another game', async () => {
    const nov10 = await teamOneGameOn(db, '2026-11-10');
    const nov13 = await teamOneGameOn(db, '2026-11-13');
    await place(await detected());
    const ofNov13 = await place(
      await detected({ referenceAt: new Date(nov10.scheduledStartAt + 1) }),
    );
    const { event } = await insertCalendarCase(db, {
      playerId: P01,
      derivedGameId: nov13.gameId,
      createdAt: NOW,
    });
    const sheetId = ofNov13.kind === 'produced' ? ofNov13.sheetId : 0;
    expect(await addEvent(db, event.id, PASS_ID)).toStrictEqual([{ sheetId, eventId: event.id }]);
    const { sheets } = await everything();
    expect(sheets).toHaveLength(2);
  });

  it('[ALE-06] [CL-ALE-11] numbers the sheets from one sequence and never reuses a number', async () => {
    const nov10 = await teamOneGameOn(db, '2026-11-10');
    const nov13 = await teamOneGameOn(db, '2026-11-13');
    const first = await place(await detected());
    const second = await place(
      await detected({ referenceAt: new Date(nov10.scheduledStartAt + 1) }),
    );
    const numberOf = (placement: Awaited<ReturnType<typeof place>>) =>
      placement.kind === 'produced' ? placement.sheetId : 0;
    await db.delete(alertSheets).where(eq(alertSheets.id, numberOf(second)));
    const third = await place(
      await detected({ referenceAt: new Date(nov13.scheduledStartAt + 1) }),
    );
    expect(numberOf(second)).toBe(numberOf(first) + 1);
    expect(numberOf(third)).toBe(numberOf(second) + 1);
  });

  it('[ALE-01] [ALE-04] leaves nothing behind when the caller’s transaction rolls back', async () => {
    const eventId = await detected();
    const before = await everything();
    await expect(
      db.transaction(async (tx) => {
        await addEvent(tx, eventId, PASS_ID);
        throw new Error('the caller gives up');
      }),
    ).rejects.toThrow('the caller gives up');
    expect(await everything()).toStrictEqual(before);
  });
});
