import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  alertSheets,
  alertSheetSections,
  alertSheetUpdates,
  createTestDatabase,
  events,
  followedPlayers,
  games,
  outboxFacts,
  playerTeamChanges,
  recalculationJobs,
  sensitivityProfiles,
  teamSourceRefs,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAwaitingCase,
  insertBoxScores,
  insertDetectedEvent,
  insertEventType,
  insertImport,
  insertLeagueSeason,
  insertMessageFact,
  insertNotificationMessage,
  insertPlayer,
  insertProfile,
  insertRequest,
  leaguePlayerId,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { addEvent, placeSheetEvent } from './produce';
import { get } from './sheet-detail';

import type { PlacementTrigger } from './produce-facts';
import type { Database } from '@/lib/db';

// Sunday 8 November 2026, noon in New York: team 1 plays next on the 10th, then the 13th.
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
const HOUR_MS = 3_600_000;
const PASS_ID = '6f1c2a34-5b6d-4e7f-8a9b-0c1d2e3f4a5b';
const PASS: PlacementTrigger = { kind: 'pass', passId: PASS_ID };
const OWNER: PlacementTrigger = { kind: 'owner_action' };
const P01 = leaguePlayerId('p01');
const TRADE_REQUEST = 'trade-request';
const OF_TRADE = { eventTypeId: TRADE_REQUEST, sheetEventTypeId: TRADE_REQUEST } as const;
// A measured case: a final gap of 0.5 above a final baseline of 12.4 with a deviation of 3.1.
const MEASURED = {
  status: 'measured',
  statusReason: null,
  performanceIndex: 14,
  baselineSeason: '2025-26',
  baselinePhase: 'regular_season',
  baselineGameCount: 9,
  baselineMean: 12.4,
  baselineStandardDeviation: 3.1,
  baselineStatus: 'final',
  baselineIsPartial: false,
  normalizedGap: 0.5,
  gapStatus: 'final',
} as const;

// Worked example 09, sheet A: +0.83 on 7 valid cases, a possible increase of low confidence.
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
} as const;

/** The kinds of `rows`, in their order. */
const kinds = (rows: readonly Readonly<{ kind: string }>[]) => rows.map((row) => row.kind);

describe('the sheet of a placement and its joinings', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let clock: ReturnType<typeof fixedClock>;
  let nov10: Awaited<ReturnType<typeof teamOneGameOn>>;
  let team1: number;

  beforeEach(async () => {
    clock = fixedClock(NOW);
    const restoreClock = installFakeClock(clock);
    const database = await createTestDatabase();
    db = database.db;
    await insertEventType(db);
    await insertEventType(db, { id: TRADE_REQUEST, name: 'Trade request' });
    await insertLeagueSeason(db, '2026-27');
    const [team] = await db
      .select({ id: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, '1'));
    team1 = team?.id ?? 0;
    await insertPlayer(db, { overrides: { currentTeamId: team1 } });
    await insertBoxScores(db, { playerId: P01, source: 'p01', season: '2026-27' });
    await insertImport(db, { request: await insertRequest(db, { playerId: P01 }) });
    await insertProfile(db, { playerId: P01 });
    await db
      .update(sensitivityProfiles)
      .set(PROFILE_A)
      .where(eq(sensitivityProfiles.playerId, P01));
    nov10 = await teamOneGameOn(db, '2026-11-10');
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  async function detected(overrides: Partial<typeof events.$inferInsert> = {}) {
    const event = await insertDetectedEvent(db, { playerId: P01, overrides });
    return event.id;
  }
  const place = async (eventId: number, trigger: PlacementTrigger = PASS) =>
    db.transaction(async (tx) => placeSheetEvent(tx, eventId, trigger));
  /** The sheet `sheetId` as its screen reads it. */
  async function reread(sheetId: number) {
    const read = await get(db, sheetId);
    if (!read.ok) {
      throw new Error(`sheet ${String(sheetId)} not found`);
    }
    return read.value;
  }
  /** The sheet that the event `eventId` gets, as its screen reads it. */
  async function produced(eventId: number, trigger: PlacementTrigger = PASS) {
    const placement = await place(eventId, trigger);
    return reread(placement.kind === 'produced' ? placement.sheetId : 0);
  }
  /** The outbox facts, in the order they were written. */
  async function facts() {
    const rows = await db.select().from(outboxFacts).orderBy(asc(outboxFacts.id));
    return rows.map(({ kind, lot2SubjectId, passId }) => ({ kind, lot2SubjectId, passId }));
  }
  const job = async () =>
    db.insert(recalculationJobs).values({ scope: 'import', cause: 'new_cases', playerIds: [P01] });

  it('[ALE-24] [ALE-06] marks late a sheet produced after its expected game’s tip-off, with the late caveat', async () => {
    const eventId = await detected({ referenceAt: new Date(nov10.scheduledStartAt - HOUR_MS) });
    clock.advance(nov10.scheduledStartAt + HOUR_MS - NOW);
    const sheet = await produced(eventId);
    expect([sheet.isLate, sheet.expectedGames[0]?.gameId]).toStrictEqual([true, nov10.gameId]);
    expect(kinds(sheet.caveats)).toStrictEqual(['small_sample', 'effect_direction', 'late_sheet']);
  });

  it('[ALE-24] [ALE-26] gives a sheet whose case is already measured its closure at birth, and keeps open one whose case awaits its game', async () => {
    const measured = await insertAwaitingCase(db, {
      playerId: P01,
      overrides: { ...MEASURED, measuredGameId: nov10.gameId },
    });
    const born = await produced(await detected({ caseId: measured.id }));
    const awaiting = await insertAwaitingCase(db, { playerId: P01 });
    const open = await produced(
      await detected({ caseId: awaiting.id, referenceAt: new Date(nov10.scheduledStartAt + 1) }),
    );
    expect([born.status, born.outcomes.length, open.status, open.outcomes.length]).toStrictEqual([
      'closed',
      1,
      'open',
      0,
    ]);
  });

  it('[CL-ALE-20] records a game whose time is to be determined with its flag, read back through the sheet', async () => {
    await db.update(games).set({ isStartTimeTbd: true }).where(eq(games.id, nov10.gameId));
    const sheet = await produced(await detected());
    const [entry] = sheet.expectedGames;
    expect([entry?.gameId, entry?.scheduledStartAt, entry?.isStartTimeTbd]).toStrictEqual([
      nov10.gameId,
      nov10.scheduledStartAt,
      true,
    ]);
  });

  it('[CL-ALE-18] [ALE-15] records an unknown expected game with its reason', async () => {
    await db
      .update(followedPlayers)
      .set({ currentTeamId: null })
      .where(eq(followedPlayers.id, P01));
    await db.insert(playerTeamChanges).values({
      playerId: P01,
      changedAt: new Date(NOW - HOUR_MS),
      previousTeamId: team1,
      newTeamId: null,
      origin: 'entered',
    });
    const sheet = await produced(await detected());
    expect(
      sheet.expectedGames.map(({ state, unknownReason }) => [state, unknownReason]),
    ).toStrictEqual([['unknown', 'player_without_team']]);
  });

  it('[CA-ALE-08] [ALE-16] shows the high stakes of a playoff elimination expected game', async () => {
    await db
      .update(games)
      .set({ phase: 'playoffs', isEliminationGame: true })
      .where(eq(games.id, nov10.gameId));
    const sheet = await produced(await detected());
    const known = sheet.caveats.find((caveat) => caveat.kind === 'known_context');
    expect(known?.knownContextReasons).toStrictEqual(['high_stakes']);
  });

  it('[ALE-14] [ALE-16] marks the section of a type that the player’s coverage lacks, and its caveat', async () => {
    const sheet = await produced(await detected(OF_TRADE));
    expect(sheet.sections.map((section) => section.typeNotCovered)).toStrictEqual([true]);
    expect(kinds(sheet.caveats)).toContain('type_not_covered');
  });

  it('[TEL-18] [CL-ALE-09] emits no alert fact for a sheet produced while its profile is being computed, after the owner’s action or a pass', async () => {
    await job();
    const owner = await produced(await detected(OF_TRADE), OWNER);
    const later = new Date(nov10.scheduledStartAt + 1);
    const pass = await produced(await detected({ ...OF_TRADE, referenceAt: later }));
    expect(
      [owner, pass].map((sheet) =>
        sheet.sections.map((section) => [section.profileState, section.profile]),
      ),
    ).toStrictEqual([[['pending', null]], [['pending', null]]]);
    expect(await facts()).toStrictEqual([]);
  });

  it('[TEL-18] [CL-ALE-09] emits the alert at production of a frozen initial section, and none when a pending later section is added', async () => {
    const sheet = await produced(await detected());
    await job();
    const later = await detected({ ...OF_TRADE, referenceAt: new Date(NOW + 1) });
    expect(await addEvent(db, later, PASS_ID)).toStrictEqual([
      { sheetId: sheet.number, eventId: later },
    ]);
    const after = await reread(sheet.number);
    expect(after.sections.map((section) => [section.kind, section.profileState])).toStrictEqual([
      ['initial', 'frozen'],
      ['later_event', 'pending'],
    ]);
    expect(await facts()).toStrictEqual([
      { kind: 'alert_sheet_produced', lot2SubjectId: sheet.number, passId: PASS_ID },
    ]);
  });

  it('[ALE-20] [CA-ALE-10] [ALE-03] adds an event of another type before the same game as a dated section of the same sheet, with the several-events caveat', async () => {
    const sheet = await produced(await detected());
    clock.advance(HOUR_MS);
    const later = await detected({ ...OF_TRADE });
    expect(await place(later)).toStrictEqual({
      kind: 'joined',
      joining: { sheetId: sheet.number, eventId: later },
    });
    const after = await reread(sheet.number);
    expect(
      after.sections.map(({ kind, eventTypeId, addedAt, frozenAt }) => [
        kind,
        eventTypeId,
        addedAt,
        frozenAt,
      ]),
    ).toStrictEqual([
      ['initial', 'media-storm', NOW, NOW],
      ['later_event', TRADE_REQUEST, NOW + HOUR_MS, NOW + HOUR_MS],
    ]);
    expect(kinds(after.caveats)).toContain('several_events');
    expect(kinds(after.updates)).toStrictEqual(['event_added', 'caveats_changed']);
    expect(await db.select({ id: alertSheets.id }).from(alertSheets)).toStrictEqual([
      { id: sheet.number },
    ]);
  });

  it('[ALE-20] [CA-ALE-10] puts an event of the same type in the existing section', async () => {
    const sheet = await produced(await detected());
    const later = await detected({ referenceAt: new Date(NOW + 1) });
    await place(later);
    const after = await reread(sheet.number);
    expect(after.sections.map((section) => section.events.length)).toStrictEqual([2]);
    expect(kinds(after.caveats)).toContain('several_events');
  });

  it('[ALE-20] [CL-ALE-16] holds a vacated later section again when an event of its type joins, the initial section keeping its mark', async () => {
    const first = await detected();
    const sheet = await produced(first);
    await place(await detected({ ...OF_TRADE, referenceAt: new Date(NOW + 1) }));
    await db
      .update(alertSheetSections)
      .set({ vacatedByEventId: first })
      .where(eq(alertSheetSections.alertSheetId, sheet.number));
    await place(await detected({ ...OF_TRADE, referenceAt: new Date(NOW + 2) }));
    await place(await detected({ referenceAt: new Date(NOW + 3) }));
    const sections = await db
      .select({
        kind: alertSheetSections.kind,
        vacatedByEventId: alertSheetSections.vacatedByEventId,
      })
      .from(alertSheetSections)
      .where(eq(alertSheetSections.alertSheetId, sheet.number))
      .orderBy(asc(alertSheetSections.id));
    expect(sections).toStrictEqual([
      { kind: 'initial', vacatedByEventId: first },
      { kind: 'later_event', vacatedByEventId: null },
    ]);
  });

  it('[CL-ALE-14] [TEL-11] [ALE-26] reopens a canceled sheet of the game for a new event, with its alert when it was never notified', async () => {
    const first = await detected();
    const sheet = await produced(first, OWNER);
    await db
      .update(events)
      .set({
        detectedStatus: 'dismissed',
        dismissalReason: 'not_an_event',
        dismissedAt: new Date(NOW),
      })
      .where(eq(events.id, first));
    await db
      .update(alertSheets)
      .set({ status: 'canceled', cancellationReason: 'all_events_dismissed' })
      .where(eq(alertSheets.id, sheet.number));
    await place(await detected({ referenceAt: new Date(NOW + 1) }));
    const after = await reread(sheet.number);
    expect([after.status, after.cancellationReason]).toStrictEqual(['open', null]);
    const reopened = after.updates.find((update) => update.kind === 'status_changed');
    expect(reopened?.detail).toStrictEqual({ from: 'canceled', to: 'open' });
    expect(await facts()).toStrictEqual([
      { kind: 'alert_sheet_produced', lot2SubjectId: sheet.number, passId: PASS_ID },
    ]);
  });

  it('[CL-ALE-17] [TEL-12] makes an event joining a notified sheet an alert update about its entry', async () => {
    const sheet = await produced(await detected(), OWNER);
    const message = await insertNotificationMessage(db, {
      overrides: { kind: 'alert', status: 'grouped' },
    });
    await insertMessageFact(db, { message, overrides: { alertSheetId: sheet.number } });
    const later = await detected({ referenceAt: new Date(NOW + 1) });
    await place(later);
    const [added] = await db
      .select({ id: alertSheetUpdates.id })
      .from(alertSheetUpdates)
      .where(eq(alertSheetUpdates.kind, 'event_added'));
    expect(await facts()).toStrictEqual([
      { kind: 'alert_sheet_updated', lot2SubjectId: added?.id, passId: PASS_ID },
    ]);
  });

  it('[ALE-19] [ALE-20] [CL-ALE-07] adds after the freeze only the caveats of the section and event added, the frozen ones unchanged', async () => {
    const sheet = await produced(await detected());
    await db
      .update(alertSheets)
      .set({ caveatsFrozenAt: new Date(NOW) })
      .where(eq(alertSheets.id, sheet.number));
    await db
      .update(games)
      .set({ phase: 'playoffs', isEliminationGame: true })
      .where(eq(games.id, nov10.gameId));
    await place(await detected({ ...OF_TRADE, referenceAt: new Date(NOW + 1) }));
    const after = await reread(sheet.number);
    expect(after.caveats.map(({ kind, eventTypeId }) => [kind, eventTypeId])).toStrictEqual([
      ['small_sample', 'media-storm'],
      ['effect_direction', 'media-storm'],
      ['effect_direction', TRADE_REQUEST],
      ['several_events', null],
      ['type_not_covered', TRADE_REQUEST],
    ]);
  });
});
