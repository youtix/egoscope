import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  alertSheets,
  alertSheetSections,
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
import { markConsumed, pending } from '@/lib/outbox';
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
  readInStorageOrder,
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
const NEXT_PASS_ID = '7a2b3c45-6d7e-4f80-9a1b-2c3d4e5f6a7b';
const OWNER: PlacementTrigger = { kind: 'owner_action' };
const P01 = leaguePlayerId('p01');
const TRADE_REQUEST = 'trade-request';
// Under the default threshold of 70 plus the vigilance margin of 10.
const NEAR_THRESHOLD = 75;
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
  // Places in storage order, so that a read that lets in another row can meet it first.
  const place = async (eventId: number, trigger: PlacementTrigger = PASS) =>
    readInStorageOrder(db, async (tx) => placeSheetEvent(tx, eventId, trigger));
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
  /** Cancels the sheet `sheetId`, its only event `eventId` dismissed (ALE-22). */
  async function cancel(sheetId: number, eventId: number) {
    await db
      .update(events)
      .set({
        detectedStatus: 'dismissed',
        dismissalReason: 'not_an_event',
        dismissedAt: new Date(NOW),
      })
      .where(eq(events.id, eventId));
    await db
      .update(alertSheets)
      .set({ status: 'canceled', cancellationReason: 'all_events_dismissed' })
      .where(eq(alertSheets.id, sheetId));
  }
  /** The details of the sheet's status changes, in their order. */
  const statusChanges = (sheet: Awaited<ReturnType<typeof reread>>) =>
    sheet.updates
      .filter((update) => update.kind === 'status_changed')
      .map((update) => update.detail);

  it('[ALE-24] [ALE-06] marks late a sheet produced after its expected game’s tip-off, with the late caveat', async () => {
    const later = await detected({ referenceAt: new Date(nov10.scheduledStartAt + 1) });
    const onTime = await produced(later);
    const eventId = await detected({ referenceAt: new Date(nov10.scheduledStartAt - HOUR_MS) });
    const at = nov10.scheduledStartAt + HOUR_MS;
    clock.advance(at - NOW);
    const sheet = await produced(eventId);
    const onTimeAfter = await reread(onTime.number);
    expect([onTimeAfter.isLate, sheet.isLate]).toStrictEqual([false, true]);
    expect(sheet.expectedGames[0]?.gameId).toBe(nov10.gameId);
    expect(sheet.caveats.map((caveat) => caveat.computedAt)).toStrictEqual([at, at, at]);
    expect(kinds(sheet.caveats)).toStrictEqual(['small_sample', 'effect_direction', 'late_sheet']);
  });

  it('[ALE-24] [ALE-06] judges the late mark against the measured game that the event’s awaiting case already has, before the expected game', async () => {
    const nov13 = await teamOneGameOn(db, '2026-11-13');
    const awaitingOn = async (measuredGameId: number) =>
      insertAwaitingCase(db, { playerId: P01, overrides: { measuredGameId } });
    // Another event's case, written first, is measured on the game that has started.
    const [other, awaiting] = [await awaitingOn(nov10.gameId), await awaitingOn(nov13.gameId)];
    await detected({ caseId: other.id });
    const eventId = await detected({
      caseId: awaiting.id,
      referenceAt: new Date(nov10.scheduledStartAt - HOUR_MS),
    });
    clock.advance(nov10.scheduledStartAt + HOUR_MS - NOW);
    const sheet = await produced(eventId);
    expect([sheet.status, sheet.isLate, sheet.expectedGames[0]?.gameId]).toStrictEqual([
      'open',
      false,
      nov10.gameId,
    ]);
    expect(kinds(sheet.caveats)).toStrictEqual(['small_sample', 'effect_direction']);
  });

  it('[ALE-24] [ALE-26] [CL-ALE-28] gives a sheet whose case is already measured its closure at birth, and keeps open one whose case awaits its game', async () => {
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

  it('[ALE-26] reopens a closed sheet that an event joins, which closes again once its case is measured too and stays open while one awaits its game', async () => {
    const nov13 = await teamOneGameOn(db, '2026-11-13');
    // A case is measured once per game: the second one on the game after.
    const measured = async (measuredGameId: number) =>
      insertAwaitingCase(db, { playerId: P01, overrides: { ...MEASURED, measuredGameId } });
    const [first, second] = [await measured(nov10.gameId), await measured(nov13.gameId)];
    const sheet = await produced(await detected({ caseId: first.id }));
    await place(await detected({ caseId: second.id, referenceAt: new Date(NOW + 1) }));
    const closedAgain = await reread(sheet.number);
    const awaiting = await insertAwaitingCase(db, { playerId: P01 });
    await place(await detected({ caseId: awaiting.id, referenceAt: new Date(NOW + 2) }));
    const reopened = await reread(sheet.number);
    const reopening = { from: 'closed', to: 'open' };
    const closing = { from: 'open', to: 'closed' };
    expect([closedAgain.status, reopened.status]).toStrictEqual(['closed', 'open']);
    expect([statusChanges(closedAgain), statusChanges(reopened)]).toStrictEqual([
      [closing, reopening, closing],
      [closing, reopening, closing, reopening],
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

  it('[TEL-18] [CL-ALE-09] [CL-ALE-28] emits the alert at production of a frozen initial section, and none when a pending later section is added', async () => {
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
    const at = NOW + HOUR_MS;
    clock.advance(HOUR_MS);
    const later = await detected({ ...OF_TRADE });
    expect(await place(later)).toStrictEqual({
      kind: 'joined',
      joining: { sheetId: sheet.number, eventId: later },
    });
    const after = await reread(sheet.number);
    expect(
      after.sections.map(({ kind, eventTypeId, addedAt, frozenAt, events: placed }) => [
        kind,
        eventTypeId,
        addedAt,
        frozenAt,
        placed[0]?.addedAt,
      ]),
    ).toStrictEqual([
      ['initial', 'media-storm', NOW, NOW, NOW],
      ['later_event', TRADE_REQUEST, at, at, at],
    ]);
    expect(after.caveats.map(({ kind, computedAt }) => [kind, computedAt])).toStrictEqual([
      ['small_sample', NOW],
      ['effect_direction', NOW],
      ['effect_direction', at],
      ['several_events', at],
      ['type_not_covered', at],
    ]);
    expect(
      after.updates.map((update) => [
        update.kind,
        update.occurredAt,
        update.playerEventId,
        update.sectionId,
      ]),
    ).toStrictEqual([
      ['event_added', at, later, after.sections[1]?.id],
      ['caveats_changed', at, null, null],
    ]);
    expect(await db.select({ id: alertSheets.id }).from(alertSheets)).toStrictEqual([
      { id: sheet.number },
    ]);
  });

  it('[ALE-20] [CA-ALE-10] puts an event of the same type in the existing section of its own sheet, a joining that changes no caveat writing no change of them', async () => {
    const earlier = await produced(await detected());
    const tipOff = nov10.scheduledStartAt;
    const sheet = await produced(await detected({ referenceAt: new Date(tipOff + 1) }));
    await place(await detected({ referenceAt: new Date(tipOff + 2) }));
    await place(await detected({ referenceAt: new Date(tipOff + 3) }));
    const [before, after] = [await reread(earlier.number), await reread(sheet.number)];
    expect(
      [before, after].map((read) => read.sections.map((section) => section.events.length)),
    ).toStrictEqual([[1], [3]]);
    expect(kinds(after.caveats)).toContain('several_events');
    expect(kinds(after.updates)).toStrictEqual(['event_added', 'caveats_changed', 'event_added']);
  });

  it('[ALE-20] [CL-ALE-16] holds a vacated later section again when an event of its type joins, the initial section keeping its mark', async () => {
    const first = await detected();
    const sheet = await produced(first);
    await place(await detected({ ...OF_TRADE, referenceAt: new Date(NOW + 1) }));
    await db
      .update(alertSheetSections)
      .set({ vacatedByEventId: first })
      .where(eq(alertSheetSections.alertSheetId, sheet.number));
    const marks = async () =>
      db
        .select({ vacatedByEventId: alertSheetSections.vacatedByEventId })
        .from(alertSheetSections)
        .where(eq(alertSheetSections.alertSheetId, sheet.number))
        .orderBy(asc(alertSheetSections.id));
    await place(await detected({ referenceAt: new Date(NOW + 2) }));
    const afterInitialType = await marks();
    await place(await detected({ ...OF_TRADE, referenceAt: new Date(NOW + 3) }));
    expect([afterInitialType, await marks()]).toStrictEqual([
      [{ vacatedByEventId: first }, { vacatedByEventId: first }],
      [{ vacatedByEventId: first }, { vacatedByEventId: null }],
    ]);
  });

  it('[CL-ALE-14] [TEL-11] [ALE-26] reopens a canceled sheet of the game for a new event, with its alert again when it was never notified, its first fact already consumed', async () => {
    const [first, onNov13] = [
      await detected(),
      await detected({ referenceAt: new Date(nov10.scheduledStartAt + 1) }),
    ];
    const sheet = await produced(first);
    const canceled = await produced(onNov13, OWNER);
    await cancel(canceled.number, onNov13);
    await db.transaction(async (tx) => {
      const [fact] = await tx.select({ id: outboxFacts.id }).from(outboxFacts);
      await markConsumed(tx, [fact?.id ?? 0]);
    });
    const message = await insertNotificationMessage(db, {
      overrides: { kind: 'alert', status: 'discarded', discardReason: 'moot' },
    });
    await insertMessageFact(db, { message, overrides: { alertSheetId: sheet.number } });
    await cancel(sheet.number, first);
    clock.advance(HOUR_MS);
    await place(await detected({ referenceAt: new Date(NOW + 1) }), {
      kind: 'pass',
      passId: NEXT_PASS_ID,
    });
    const [after, other] = [await reread(sheet.number), await reread(canceled.number)];
    expect([after.status, other.status]).toStrictEqual(['open', 'canceled']);
    expect(after.cancellationReason).toBeNull();
    expect(statusChanges(after)).toStrictEqual([{ from: 'canceled', to: 'open' }]);
    const reopening = after.updates.find((update) => update.kind === 'status_changed');
    expect(reopening?.occurredAt).toBe(NOW + HOUR_MS);
    const unconsumed = await pending(db);
    expect(
      unconsumed.map(({ kind, lot2SubjectId, passId }) => [kind, lot2SubjectId, passId]),
    ).toStrictEqual([['alert_sheet_produced', sheet.number, NEXT_PASS_ID]]);
  });

  it('[CL-ALE-09] [CL-ALE-17] [TEL-11] emits nothing when a pass event joins an open sheet never notified, nor when it reopens a canceled sheet whose initial values are pending', async () => {
    const open = await produced(await detected(), OWNER);
    await place(await detected({ referenceAt: new Date(NOW + 1) }));
    await job();
    const tradeAt = (offsetMs: number) => ({
      ...OF_TRADE,
      referenceAt: new Date(nov10.scheduledStartAt + offsetMs),
    });
    const first = await detected(tradeAt(1));
    const canceled = await produced(first, OWNER);
    await cancel(canceled.number, first);
    await place(await detected(tradeAt(2)));
    const [joined, reopened] = [await reread(open.number), await reread(canceled.number)];
    expect([joined.status, reopened.status, reopened.sections[0]?.profileState]).toStrictEqual([
      'open',
      'open',
      'pending',
    ]);
    expect(await facts()).toStrictEqual([]);
  });

  it('[CL-ALE-17] [TEL-12] [CL-TEL-05] makes an event joining a notified sheet before its tip-off an alert update about its entry, and one joining after it none', async () => {
    const sheet = await produced(await detected(), OWNER);
    const message = await insertNotificationMessage(db, {
      overrides: { kind: 'alert', status: 'grouped' },
    });
    await insertMessageFact(db, { message, overrides: { alertSheetId: sheet.number } });
    const later = await detected({ referenceAt: new Date(NOW + 1) });
    await place(later);
    clock.advance(nov10.scheduledStartAt + HOUR_MS - NOW);
    const afterTipOff = await detected({ referenceAt: new Date(nov10.scheduledStartAt - HOUR_MS) });
    expect(await place(afterTipOff)).toMatchObject({ kind: 'joined' });
    const after = await reread(sheet.number);
    const added = after.updates.filter((update) => update.kind === 'event_added');
    expect(added.map(({ playerEventId, sectionId }) => [playerEventId, sectionId])).toStrictEqual([
      [later, after.sections[0]?.id],
      [afterTipOff, after.sections[0]?.id],
    ]);
    expect(await facts()).toStrictEqual([
      { kind: 'alert_sheet_updated', lot2SubjectId: added[0]?.id, passId: PASS_ID },
    ]);
  });

  it('[CL-ALE-14] [CL-ALE-28] [CL-ALE-29] [TEL-11] emits nothing when a canceled sheet reopens whose initial section is pending, whatever the state of its later section', async () => {
    await job();
    const first = await detected(OF_TRADE);
    const sheet = await produced(first, OWNER);
    // The media storm has a profile, so its section is frozen beside the pending one.
    await place(await detected({ referenceAt: new Date(NOW + 1) }), OWNER);
    // Written again, the initial section is stored after the later one, and stays there:
    // the event that reopens the sheet is of its type, and writes neither section.
    await db
      .update(alertSheetSections)
      .set({ frozenAt: null })
      .where(eq(alertSheetSections.kind, 'initial'));
    await cancel(sheet.number, first);
    await place(await detected({ ...OF_TRADE, referenceAt: new Date(NOW + 2) }));
    const after = await reread(sheet.number);
    expect([after.status, after.sections.map((section) => section.profileState)]).toStrictEqual([
      'open',
      ['pending', 'frozen'],
    ]);
    expect(await facts()).toStrictEqual([]);
  });

  it.each([
    { change: 'gained', known: [] },
    { change: 'lost', known: ['known_context'] },
  ])(
    '[ALE-16] [ALE-19] [ALE-20] [CL-ALE-07] adds to the caveats shown before the tip-off only those of an event and section joining after it, an elimination flag $change since changing nothing',
    async ({ change, known }) => {
      const setElimination = async (isEliminationGame: boolean) =>
        db
          .update(games)
          .set({ phase: 'playoffs', isEliminationGame })
          .where(eq(games.id, nov10.gameId));
      await setElimination(change === 'lost');
      const sheet = await produced(await detected());
      clock.advance(nov10.scheduledStartAt + HOUR_MS - NOW);
      await setElimination(change === 'gained');
      const later = await detected({
        ...OF_TRADE,
        referenceAt: new Date(nov10.scheduledStartAt - HOUR_MS),
        detectionConfidence: NEAR_THRESHOLD,
      });
      await place(later);
      const after = await reread(sheet.number);
      expect(
        after.caveats.map((row) => [row.kind, row.eventTypeId ?? row.playerEventId]),
      ).toStrictEqual([
        ['small_sample', 'media-storm'],
        ['effect_direction', 'media-storm'],
        ...known.map((kind) => [kind, null]),
        ['effect_direction', TRADE_REQUEST],
        ['several_events', null],
        ['confidence_near_threshold', later],
        ['type_not_covered', TRADE_REQUEST],
      ]);
    },
  );
});
