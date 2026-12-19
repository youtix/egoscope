import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  alertSheetCaveats,
  alertSheetEvents,
  alertSheetOutcomes,
  alertSheets,
  alertSheetSections,
  alertSheetSnapshots,
  alertSheetUpdates,
  createTestDatabase,
  games,
  outboxFacts,
  sensitivityProfiles,
} from '@/lib/db';
import { getProfile } from '@/lib/sensitivity';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertAwaitingCase,
  insertDetectedEvent,
  insertEventType,
  insertExpectedGame,
  insertLeagueSeason,
  insertPlayer,
  insertProfile,
  insertSheetCaveat,
  insertSheetEvent,
  insertSheetOutcome,
  insertSheetSection,
  insertTrackedCase,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { close } from './close';

import type { cases, Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 12, 0));
const HOUR_MS = 3_600_000;
const TRADE_REQUEST = 'trade-request';
// Ranks of games of the season by scheduled start: three games a round, a round every three days.
const LATER = 9;
const LATEST = 24;
// A measured case: a final gap of 0.5 above a final baseline of 12.4 with a deviation of 3.1.
const MEASURED = {
  status: 'measured',
  statusReason: null,
  performanceIndex: 14,
  baselineSeason: '2024-25',
  baselinePhase: 'regular_season',
  baselineGameCount: 9,
  baselineMean: 12.4,
  baselineStandardDeviation: 3.1,
  baselineStatus: 'final',
  baselineIsPartial: false,
  normalizedGap: 0.5,
  gapStatus: 'final',
} as const;
const NOT_MEASURABLE = { status: 'not_measurable', statusReason: 'no_game_within_window' } as const;
const CLOSED = { from: 'open', to: 'closed' };
// The columns of an event the owner dismissed, whatever its case.
const DISMISSED = {
  detectedStatus: 'dismissed',
  dismissalReason: 'not_an_event',
  dismissedAt: new Date(AT),
} as const;

/** The instant `hours` after the instant `start` (epoch milliseconds), as a column takes it. */
const after = (start: number, hours: number): Date => new Date(start + hours * HOUR_MS);

describe('closing an alert sheet', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let playerId: string;
  let gameList: { id: number; start: number }[];

  /** The game of rank `rank` in the season, by scheduled start. */
  const game = (rank: number) => gameList[rank] ?? { id: 0, start: 0 };

  /** A case of the player, measured at the game of rank `rank`, awaiting its game for null, then `overrides`. */
  async function caseAt(
    rank: number | null,
    overrides: Partial<typeof cases.$inferInsert> = {},
  ): Promise<number> {
    const measured = rank === null ? {} : { ...MEASURED, measuredGameId: game(rank).id };
    const row = await insertAwaitingCase(db, {
      playerId,
      overrides: { ...measured, ...overrides },
    });
    return row.id;
  }

  /** A detected event of the player on the case, or on none. */
  async function eventOn(caseId: number | null, overrides = {}): Promise<number> {
    const row = await insertDetectedEvent(db, { playerId, overrides: { caseId, ...overrides } });
    return row.id;
  }

  /**
   * An open sheet of the player, produced an hour before the first game of the season
   * unless `overrides` says otherwise, its initial section holding the events given, whose
   * sheet-event rows are written in that order.
   */
  async function sheetOf(eventIds: readonly number[], overrides = {}): Promise<number> {
    const sheet = await insertAlertSheet(db, {
      playerId,
      overrides: { producedAt: after(game(0).start, -1), ...overrides },
    });
    const section = await insertSheetSection(db, { alertSheetId: sheet.id });
    for (const playerEventId of eventIds) {
      await insertSheetEvent(db, { sectionId: section.id, playerEventId });
    }
    return sheet.id;
  }

  /** The status and the late mark of the sheet. */
  async function sheetMarks(sheetId: number) {
    const [sheet] = await db.select().from(alertSheets).where(eq(alertSheets.id, sheetId));
    return { status: sheet?.status, isLate: sheet?.isLate };
  }

  /** The entries of the sheet's journal, in the order they were written. */
  async function entriesOf(sheetId: number) {
    const rows = await db
      .select()
      .from(alertSheetUpdates)
      .where(eq(alertSheetUpdates.alertSheetId, sheetId))
      .orderBy(asc(alertSheetUpdates.id));
    return rows.map(({ kind, playerEventId, detail, occurredAt }) => ({
      kind,
      playerEventId,
      detail,
      occurredAt: occurredAt.getTime(),
    }));
  }

  /** The kinds of the sheet's caveats, in the order they were written. */
  async function caveatKindsOf(sheetId: number) {
    const rows = await db
      .select({ kind: alertSheetCaveats.kind })
      .from(alertSheetCaveats)
      .where(eq(alertSheetCaveats.alertSheetId, sheetId))
      .orderBy(asc(alertSheetCaveats.id));
    return rows.map((row) => row.kind);
  }

  /** Everything that a closure writes, to show that a call wrote nothing. */
  const everything = async () => ({
    sheets: await db.select().from(alertSheets).orderBy(asc(alertSheets.id)),
    outcomes: await db.select().from(alertSheetOutcomes).orderBy(asc(alertSheetOutcomes.id)),
    snapshots: await db.select().from(alertSheetSnapshots).orderBy(asc(alertSheetSnapshots.id)),
    caveats: await db.select().from(alertSheetCaveats).orderBy(asc(alertSheetCaveats.id)),
    entries: await db.select().from(alertSheetUpdates).orderBy(asc(alertSheetUpdates.id)),
  });

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(AT));
    await insertEventType(db);
    await insertEventType(db, { id: TRADE_REQUEST, name: 'Trade request' });
    ({ id: playerId } = await insertPlayer(db));
    await insertLeagueSeason(db, '2024-25');
    const rows = await db
      .select({ id: games.id, start: games.scheduledStartAt })
      .from(games)
      .orderBy(asc(games.scheduledStartAt), asc(games.id));
    gameList = rows.map((row) => ({ id: row.id, start: row.start.getTime() }));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[ALE-26] [ALE-27] [CL-ALE-12] closes a sheet whose cases left awaiting: one outcome per non-dismissed event with the values it shows, the profile after the case once per case, the entries, and nothing more on a second call', async () => {
    // The media storm profile as the recalculation that counted the case stored it.
    await insertProfile(db, { playerId });
    const computedAt = after(game(0).start, 30);
    await db
      .update(sensitivityProfiles)
      .set({
        eventCount: 8,
        caseCount: 8,
        validCount: 6,
        historicalValidCount: 5,
        trackedValidCount: 1,
        excludedCount: 2,
        awaitingCount: 0,
        notMeasurableCount: 0,
        groupedEventCount: 0,
        meanGap: 0.31,
        gapDispersion: 0.2,
        rangeLow: 0.05,
        rangeHigh: 0.57,
        verdictLevel: 'possible',
        verdictDirection: 'increase',
        isFragile: true,
        profileConfidence: 'medium',
        validCaseThreshold: 5,
        computedAt,
      })
      .where(eq(sensitivityProfiles.playerId, playerId));
    // A trade request measured with a provisional gap, which no tracked case categorizes
    // and no profile holds. It is written first, so that the identifier of the shared
    // case's tracked row differs from its case's: a read that joins on the wrong column
    // finds no category.
    const ofType = { eventTypeId: TRADE_REQUEST };
    const untracked = await caseAt(1, {
      ...ofType,
      normalizedGap: 0.8,
      gapStatus: 'provisional',
      baselineMean: 11,
      baselineStandardDeviation: 2.5,
      baselineStatus: 'provisional',
    });
    const shared = await caseAt(0, { baselineStandardDeviation: 4.125 });
    await insertTrackedCase(db, { caseId: shared, overrides: { category: 'confirmed' } });
    const first = await eventOn(shared);
    const second = await eventOn(shared);
    const third = await eventOn(untracked, ofType);
    // A dismissed event whose case awaits its game neither keeps the sheet open nor gets an outcome.
    const dismissed = await eventOn(await caseAt(null), DISMISSED);
    // The sheet-event rows in the reverse order of their events: the sheet shows the
    // outcome of the earliest-recorded event, never that of the first row.
    const sheetId = await sheetOf([dismissed, third, second, first]);
    await insertExpectedGame(db, { alertSheetId: sheetId, gameId: game(0).id });
    // Another sheet, whose case awaits its game, is neither read nor closed.
    const other = await sheetOf([await eventOn(await caseAt(null))]);

    const result = await close(db, sheetId);

    const outcomes = await db
      .select({
        eventId: alertSheetEvents.playerEventId,
        recordedAt: alertSheetOutcomes.recordedAt,
        shownGap: alertSheetOutcomes.shownGap,
        shownGapStatus: alertSheetOutcomes.shownGapStatus,
        shownBaselineMean: alertSheetOutcomes.shownBaselineMean,
        shownBaselineDeviation: alertSheetOutcomes.shownBaselineDeviation,
        shownBaselineStatus: alertSheetOutcomes.shownBaselineStatus,
        shownCategory: alertSheetOutcomes.shownCategory,
      })
      .from(alertSheetOutcomes)
      .innerJoin(alertSheetEvents, eq(alertSheetEvents.id, alertSheetOutcomes.alertSheetEventId))
      .innerJoin(
        alertSheetSections,
        eq(alertSheetSections.id, alertSheetEvents.alertSheetSectionId),
      )
      .where(eq(alertSheetSections.alertSheetId, sheetId))
      .orderBy(asc(alertSheetEvents.playerEventId));
    // Each snapshot with the event whose outcome owns it.
    const snapshots = await db
      .select({ eventId: alertSheetEvents.playerEventId, snapshot: alertSheetSnapshots })
      .from(alertSheetSnapshots)
      .innerJoin(
        alertSheetOutcomes,
        eq(alertSheetOutcomes.id, alertSheetSnapshots.alertSheetOutcomeId),
      )
      .innerJoin(alertSheetEvents, eq(alertSheetEvents.id, alertSheetOutcomes.alertSheetEventId));
    const [owned] = snapshots;
    const profile = await getProfile(db, { playerId, eventTypeId: 'media-storm' });
    const ofSharedCase = {
      recordedAt: new Date(AT),
      shownGap: 0.5,
      shownGapStatus: 'final',
      shownBaselineMean: 12.4,
      shownBaselineDeviation: 4.125,
      shownBaselineStatus: 'final',
      shownCategory: 'confirmed',
    };
    expect({
      result,
      marks: await sheetMarks(sheetId),
      otherMarks: await sheetMarks(other),
      outcomes,
      snapshots,
      entries: await entriesOf(sheetId),
      facts: await db.select().from(outboxFacts),
    }).toStrictEqual({
      result: { ok: true, value: 'closed' },
      marks: { status: 'closed', isLate: false },
      otherMarks: { status: 'open', isLate: false },
      facts: [],
      outcomes: [
        { eventId: first, ...ofSharedCase },
        { eventId: second, ...ofSharedCase },
        {
          eventId: third,
          recordedAt: new Date(AT),
          shownGap: 0.8,
          shownGapStatus: 'provisional',
          shownBaselineMean: 11,
          shownBaselineDeviation: 2.5,
          shownBaselineStatus: 'provisional',
          shownCategory: null,
        },
      ],
      snapshots: [
        {
          eventId: first,
          snapshot: {
            id: owned?.snapshot.id,
            alertSheetSectionId: null,
            alertSheetOutcomeId: owned?.snapshot.alertSheetOutcomeId,
            kind: 'profile',
            meanGap: 0.31,
            rangeLow: 0.05,
            rangeHigh: 0.57,
            validCount: 6,
            historicalCount: 5,
            trackedCount: 1,
            excludedCount: 2,
            playerCount: null,
            verdictLevel: 'possible',
            verdictDirection: 'increase',
            profileConfidence: 'medium',
            fragile: true,
            validCaseThreshold: 5,
            computedAt,
            detail: {
              confidenceStepDownReasons: profile?.values.confidenceStepDownReasons,
              earlierVersionCaseCount: 0,
              notices: profile?.notices,
              warnings: profile?.warnings,
              excludedReasons: profile?.values.reasons.excluded,
            },
          },
        },
      ],
      entries: [
        { kind: 'outcome_recorded', playerEventId: first, detail: {}, occurredAt: AT },
        { kind: 'outcome_recorded', playerEventId: third, detail: {}, occurredAt: AT },
        { kind: 'status_changed', playerEventId: null, detail: CLOSED, occurredAt: AT },
      ],
    });
    const closed = await everything();
    expect([await close(db, sheetId), await everything()]).toStrictEqual([
      { ok: true, value: 'closed' },
      closed,
    ]);
  });

  it('[ALE-26] [CL-ALE-06] keeps open a sheet with a case awaiting its game, an event without a case or only dismissed events, leaves a canceled sheet unchanged, and refuses an unknown sheet', async () => {
    const awaiting = await sheetOf([
      await eventOn(await caseAt(0)),
      await eventOn(await caseAt(null)),
    ]);
    const caseless = await sheetOf([await eventOn(await caseAt(1)), await eventOn(null)]);
    // An open row whose events are all dismissed would close with no outcome to give.
    const allDismissed = await sheetOf([await eventOn(await caseAt(2), DISMISSED)]);
    const canceled = await sheetOf([await eventOn(await caseAt(3))], {
      status: 'canceled',
      cancellationReason: 'all_events_dismissed',
    });
    const before = await everything();

    const results = [
      await close(db, awaiting),
      await close(db, caseless),
      await close(db, allDismissed),
      await close(db, canceled),
      await close(db, canceled + 1),
    ];

    expect(results).toStrictEqual([
      { ok: true, value: 'open' },
      { ok: true, value: 'open' },
      { ok: true, value: 'open' },
      { ok: true, value: 'canceled' },
      { ok: false, error: 'sheet_not_found' },
    ]);
    expect(await everything()).toStrictEqual(before);
  });

  it('[ALE-26] [ALE-27] closes a reopened sheet whose events already have outcomes, recording only those it lacks, with no second snapshot or entry', async () => {
    await insertProfile(db, { playerId });
    // Two cases of two events each; the first event of the first case and the second of the
    // second kept the outcomes of an earlier closure, before a cancellation and a reopening.
    const [first, second] = [await caseAt(0), await caseAt(1)];
    const eventIds = [
      await eventOn(first),
      await eventOn(first),
      await eventOn(second),
      await eventOn(second),
    ];
    const sheetId = await sheetOf(eventIds);
    const sheetEvents = await db
      .select({ id: alertSheetEvents.id })
      .from(alertSheetEvents)
      .orderBy(asc(alertSheetEvents.playerEventId));
    const earlier = { recordedAt: after(game(1).start, 2), shownGap: 0.25 };
    for (const index of [0, 3]) {
      const sheetEventId = sheetEvents[index]?.id ?? 0;
      await insertSheetOutcome(db, { sheetEventId, overrides: earlier });
    }
    const before = await everything();

    const result = await close(db, sheetId);

    const closed = await everything();
    const entries = await entriesOf(sheetId);
    const sheetEventIds = sheetEvents.map(({ id }) => id);
    // The event of each outcome, by its identifier.
    const eventOf = new Map(
      closed.outcomes.map((row) => [
        row.id,
        eventIds[sheetEventIds.indexOf(row.alertSheetEventId)],
      ]),
    );
    expect({
      result,
      kept: closed.outcomes.slice(0, 2),
      outcomes: closed.outcomes.map((row) => [eventOf.get(row.id), row.recordedAt, row.shownGap]),
      snapshotOwners: closed.snapshots.map((row) => eventOf.get(row.alertSheetOutcomeId ?? 0)),
      entries: entries.map(({ kind, playerEventId, occurredAt }) => [
        kind,
        playerEventId,
        occurredAt,
      ]),
    }).toStrictEqual({
      result: { ok: true, value: 'closed' },
      kept: before.outcomes,
      outcomes: [
        [eventIds[0], earlier.recordedAt, 0.25],
        [eventIds[3], earlier.recordedAt, 0.25],
        [eventIds[1], new Date(AT), 0.5],
        [eventIds[2], new Date(AT), 0.5],
      ],
      snapshotOwners: [eventIds[2]],
      entries: [
        ['outcome_recorded', eventIds[0], earlier.recordedAt.getTime()],
        ['outcome_recorded', eventIds[3], earlier.recordedAt.getTime()],
        ['outcome_recorded', eventIds[2], AT],
        ['status_changed', null, AT],
      ],
    });
  });

  it('[CL-ALE-04] [ALE-24] marks late, against its measured game, a sheet whose profile values entered after that game started, and writes the late caveat after the freeze', async () => {
    const eventId = await eventOn(await caseAt(0));
    const sheetId = await sheetOf([eventId], {
      profileValuesEnteredAt: after(game(0).start, 1),
      caveatsFrozenAt: after(game(0).start, 0),
    });
    // The expected game, later than the timing instant, gave no mark.
    await insertExpectedGame(db, { alertSheetId: sheetId, gameId: game(LATEST).id });
    await insertSheetCaveat(db, { alertSheetId: sheetId });

    await close(db, sheetId);

    expect({
      marks: await sheetMarks(sheetId),
      caveats: await caveatKindsOf(sheetId),
      entries: await entriesOf(sheetId),
    }).toStrictEqual({
      marks: { status: 'closed', isLate: true },
      caveats: ['small_sample', 'late_sheet'],
      entries: [
        { kind: 'outcome_recorded', playerEventId: eventId, detail: {}, occurredAt: AT },
        { kind: 'status_changed', playerEventId: null, detail: CLOSED, occurredAt: AT },
        {
          kind: 'late_mark_changed',
          playerEventId: null,
          detail: { isLate: true },
          occurredAt: AT,
        },
        { kind: 'caveats_changed', playerEventId: null, detail: {}, occurredAt: AT },
      ],
    });
    const [lateCaveat] = await db
      .select()
      .from(alertSheetCaveats)
      .where(eq(alertSheetCaveats.kind, 'late_sheet'));
    expect(lateCaveat?.computedAt).toStrictEqual(new Date(AT));
  });

  it('[CL-ALE-04] [ALE-24] lifts the mark of a sheet produced before its measured game, read from the first event of the initial section whose case has one, and removes the late caveat after the freeze', async () => {
    // The earliest event, a trade request in a later section, measured at a game that
    // started before the sheet, never counts.
    const ofType = { eventTypeId: TRADE_REQUEST };
    const ofLaterSection = await eventOn(await caseAt(0, ofType), ofType);
    const gameless = await eventOn(await caseAt(null, NOT_MEASURABLE));
    const measured = await eventOn(await caseAt(LATER));
    // A later event's case, measured at a game that started before the sheet, never counts.
    const later = await eventOn(await caseAt(0));
    // Produced after its expected game started, the sheet was late until its measured game
    // is known; its other caveats froze at that start.
    const sheetId = await sheetOf([later, gameless, measured], {
      producedAt: after(game(0).start, 1),
      isLate: true,
      caveatsFrozenAt: after(game(0).start, 0),
    });
    const section = await insertSheetSection(db, {
      alertSheetId: sheetId,
      overrides: { kind: 'later_event', ...ofType },
    });
    await insertSheetEvent(db, { sectionId: section.id, playerEventId: ofLaterSection });
    await insertExpectedGame(db, { alertSheetId: sheetId, gameId: game(0).id });
    await insertSheetCaveat(db, { alertSheetId: sheetId, overrides: { kind: 'late_sheet' } });
    await insertSheetCaveat(db, { alertSheetId: sheetId });
    // Another late sheet keeps its caveat.
    const other = await sheetOf([await eventOn(await caseAt(null))], { isLate: true });
    await insertSheetCaveat(db, { alertSheetId: other, overrides: { kind: 'late_sheet' } });

    await close(db, sheetId);

    const entries = await entriesOf(sheetId);
    expect({
      marks: await sheetMarks(sheetId),
      caveats: await caveatKindsOf(sheetId),
      otherCaveats: await caveatKindsOf(other),
      entries: entries.slice(-2).map(({ kind, detail }) => [kind, detail]),
    }).toStrictEqual({
      marks: { status: 'closed', isLate: false },
      caveats: ['small_sample'],
      otherCaveats: ['late_sheet'],
      entries: [
        ['late_mark_changed', { isLate: false }],
        ['caveats_changed', {}],
      ],
    });
  });

  it('[CL-ALE-04] [ALE-24] keeps judging the mark against the current expected game when no case has a measured game', async () => {
    // Another sheet's expected game, later and written first, never counts.
    const other = await sheetOf([await eventOn(await caseAt(null))]);
    await insertExpectedGame(db, { alertSheetId: other, gameId: game(LATEST).id });
    const eventId = await eventOn(await caseAt(null, NOT_MEASURABLE));
    const sheetId = await sheetOf([eventId], { producedAt: after(game(LATER).start, 1) });
    // Nor does a superseded entry for a later game, written first.
    await insertExpectedGame(db, {
      alertSheetId: sheetId,
      gameId: game(LATEST).id,
      overrides: {
        state: 'superseded',
        supersededAt: new Date(AT),
        supersessionReason: 'postponed',
      },
    });
    await insertExpectedGame(db, { alertSheetId: sheetId, gameId: game(LATER).id });

    await close(db, sheetId);

    expect(await sheetMarks(sheetId)).toStrictEqual({ status: 'closed', isLate: true });
  });
});
