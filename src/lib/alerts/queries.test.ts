import assert from 'node:assert/strict';

import { PGlite } from '@electric-sql/pglite';
import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import * as alerts from '@/lib/alerts';
import {
  alertSheetExpectedGames,
  cases,
  createTestDatabase,
  games,
  teams,
  trackedCases,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertDetectedEvent,
  insertEventType,
  insertExpectedGame,
  insertLeagueSeason,
  insertPlayer,
  insertSheetEvent,
  insertSheetOutcome,
  insertSheetSection,
  insertSheetSnapshot,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { lateSheets, list, openSheets, sheetOfEvent } from './queries';

import type { AlertSheetRow } from './types';
import type { Database } from '@/lib/db';

const AT = toEpochMs(Date.UTC(2026, 10, 20, 12, 0));
const HOUR_MS = 3_600_000;
const TRADE_REQUEST = 'trade-request';
// The measured case's normalized gap, below zero against a possible increase: refuted.
const REFUTED_GAP = -0.8;
const PERFORMANCE_INDEX = 9.1;
const BASELINE_MEAN = 12.4;
const BASELINE_DEVIATION = 4.125;
const BASELINE_GAMES = 9;
const CASE_LEAD_HOURS = 48;
// A few sheets of each state, then ten times as many, read with as many statements.
const FEW_SHEETS = 3;
const MANY_SHEETS = 30;
// Eighty years: a sheet produced so long before AT or after it is out of any instant that
// would stand for an open bound, such as 1970 or 2100.
const FAR_HOURS = 80 * 365 * 24;
// A section that waits for its profile.
const PENDING = { profileState: 'pending', frozenAt: null } as const;

/** An instant `hours` after AT, as a column takes it. */
const at = (hours: number): Date => new Date(AT + hours * HOUR_MS);

/** The same instant, as the reads give it and the filters take it. */
const instantAt = (hours: number) => toEpochMs(AT + hours * HOUR_MS);

/** The numbers of the lines, in their order. */
const numbers = (lines: readonly Readonly<{ number: number }>[]) =>
  lines.map((line) => line.number);

/** The numbers of the sheets that `filters` keep, whatever their section, in ascending order. */
async function kept(db: Database, filters: alerts.AlertSheetFilters): Promise<readonly number[]> {
  const { open, closed, canceled } = await list(db, filters);
  return numbers([...open, ...closed, ...canceled]).toSorted((a, b) => a - b);
}

/** Whether the expected game on the line of sheet `number` records its time as to be determined. */
const flagOf = (lines: readonly alerts.AlertSheetLine[], number: number) =>
  lines.find((line) => line.number === number)?.expectedGame?.isStartTimeTbd;

/** Counts the statements that `db` sends from now on. */
function statementCounter(db: Database): () => number {
  const client: unknown = Reflect.get(db, '$client');
  assert.ok(client instanceof PGlite);
  const query = vi.spyOn(client, 'query');
  onTestFinished(() => {
    query.mockRestore();
  });
  return () => query.mock.calls.length;
}

/** The games of `rows` that start after the one before them, so that no two share a tip-off. */
const distinctStarts = (rows: readonly Readonly<{ id: number; start: Date }>[]) =>
  rows
    .filter((row, index) => row.start.getTime() !== rows[index - 1]?.start.getTime())
    .map((row) => row.id);

describe('the alert history', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let p01: string;
  let p01Name: string;
  let p02: string;
  let gameIds: number[];

  type SheetShape = Readonly<{
    playerId: string;
    producedAt?: number;
    status?: AlertSheetRow['status'];
    cancellationReason?: AlertSheetRow['cancellationReason'];
    isLate?: boolean;
    gameId?: number | null;
    verdict?: 'inconclusive' | 'possible' | 'probable';
  }>;

  /** A sheet of `shape`, its initial media storm frozen with its verdict, its live game, or an unknown one. */
  async function sheet(shape: SheetShape): Promise<number> {
    const { producedAt = 0, gameId = null, verdict = 'possible', ...columns } = shape;
    const { id } = await insertAlertSheet(db, {
      playerId: shape.playerId,
      overrides: { ...columns, producedAt: at(producedAt) },
    });
    const section = await insertSheetSection(db, { alertSheetId: id });
    const verdictDirection = verdict === 'inconclusive' ? null : 'increase';
    await insertSheetSnapshot(db, {
      owner: { sectionId: section.id },
      overrides: { verdictLevel: verdict, verdictDirection },
    });
    await insertExpectedGame(db, { alertSheetId: id, gameId });
    return id;
  }

  /** A sheet of the first player whose initial section has no profile: it waits for it, or was frozen without one. */
  async function sheetWithoutProfile(state: 'pending' | 'frozen', producedAt = 0) {
    const columns = { producedAt: at(producedAt) };
    const { id } = await insertAlertSheet(db, { playerId: p01, overrides: columns });
    const overrides = state === 'pending' ? PENDING : {};
    const section = await insertSheetSection(db, { alertSheetId: id, overrides });
    return { id, sectionId: section.id };
  }

  /** A later section of the trade request on the sheet. */
  async function tradeSection(alertSheetId: number) {
    return insertSheetSection(db, {
      alertSheetId,
      overrides: { kind: 'later_event', eventTypeId: TRADE_REQUEST },
    });
  }

  /** A measured case of the first player at his first game, refuted by its tracking. */
  async function refutedCase(): Promise<number> {
    const [measured] = await db
      .insert(cases)
      .values({
        playerId: p01,
        eventTypeId: 'media-storm',
        origin: 'tracked',
        status: 'measured',
        referenceInstantOrigin: 'known_instant',
        referenceInstantAt: at(-CASE_LEAD_HOURS),
        measuredGameId: gameIds[0],
        performanceIndex: PERFORMANCE_INDEX,
        baselineSeason: '2024-25',
        baselinePhase: 'regular_season',
        baselineGameCount: BASELINE_GAMES,
        baselineMean: BASELINE_MEAN,
        baselineStandardDeviation: BASELINE_DEVIATION,
        baselineStatus: 'final',
        baselineIsPartial: false,
        normalizedGap: REFUTED_GAP,
        gapStatus: 'final',
      })
      .returning({ id: cases.id });
    const caseId = measured?.id ?? 0;
    await db.insert(trackedCases).values({ caseId, category: 'refuted' });
    return caseId;
  }

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(AT));
    await insertEventType(db);
    await insertEventType(db, { id: TRADE_REQUEST, name: 'Trade request' });
    ({ id: p01, displayName: p01Name } = await insertPlayer(db));
    ({ id: p02 } = await insertPlayer(db, { source: 'p02' }));
    await insertLeagueSeason(db, '2024-25');
    gameIds = distinctStarts(
      await db
        .select({ id: games.id, start: games.scheduledStartAt })
        .from(games)
        .orderBy(asc(games.scheduledStartAt), asc(games.id)),
    );
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[ALE-28] [IHM-33] lists every sheet, canceled and late ones included, each line with its number, player, types, verdict at issue, game and state', async () => {
    const [, gameId = 0, replacedGameId = 0] = gameIds;
    const { id: open } = await insertAlertSheet(db, { playerId: p01, overrides: { isLate: true } });
    // The later section is written first, so that its identifier comes before the initial one's,
    // and its type comes first by name and by identifier: only the time of adding orders them.
    const later = await insertSheetSection(db, {
      alertSheetId: open,
      overrides: { kind: 'later_event', addedAt: at(2) },
    });
    const trade = { eventTypeId: TRADE_REQUEST };
    const initial = await insertSheetSection(db, { alertSheetId: open, overrides: trade });
    await insertSheetSnapshot(db, {
      owner: { sectionId: later.id },
      overrides: { verdictLevel: 'probable' },
    });
    const counts = { validCount: 9, historicalCount: 7, trackedCount: 2 };
    await insertSheetSnapshot(db, { owner: { sectionId: initial.id }, overrides: counts });
    await insertSheetSnapshot(db, {
      owner: { sectionId: initial.id },
      overrides: { kind: 'trend', validCount: 40, playerCount: 6, historicalCount: null },
    });
    await insertExpectedGame(db, {
      alertSheetId: open,
      gameId: replacedGameId,
      overrides: { state: 'superseded', supersededAt: at(1), supersessionReason: 'postponed' },
    });
    const live = await insertExpectedGame(db, { alertSheetId: open, gameId });
    const [opponent] = await db
      .select()
      .from(teams)
      .where(eq(teams.id, live.opponentTeamId ?? 0));
    const closed = await sheet({ playerId: p02, status: 'closed', producedAt: -1 });
    const canceled = await sheet({
      playerId: p01,
      status: 'canceled',
      cancellationReason: 'all_events_dismissed',
      producedAt: -2,
    });

    const history = await list(db);

    expect(history).toMatchObject({
      closed: [{ number: closed, status: 'closed', outcomes: [] }],
      canceled: [
        { number: canceled, status: 'canceled', cancellationReason: 'all_events_dismissed' },
      ],
    });
    expect(history.open).toStrictEqual([
      {
        number: open,
        player: { id: p01, displayName: p01Name },
        producedAt: AT,
        eventTypes: [
          { id: TRADE_REQUEST, name: 'Trade request' },
          { id: 'media-storm', name: 'Media storm' },
        ],
        issuedProfile: {
          meanGap: 0.42,
          rangeLow: 0.1,
          rangeHigh: 0.74,
          validCount: 9,
          historicalCount: 7,
          trackedCount: 2,
          excludedCount: 1,
          playerCount: null,
          verdictLevel: 'possible',
          verdictDirection: 'increase',
          profileConfidence: 'medium',
          fragile: false,
          validCaseThreshold: 5,
          computedAt: AT,
          detail: {},
        },
        isProfilePending: false,
        expectedGame: {
          id: live.id,
          state: 'current',
          gameId,
          scheduledStartAt: live.scheduledStartAt?.getTime(),
          isStartTimeTbd: false,
          opponent,
          isHome: true,
          passedGameId: null,
          unknownReason: null,
          recordedAt: AT,
          supersededAt: null,
          supersessionReason: null,
        },
        status: 'open',
        cancellationReason: null,
        isLate: true,
        outcomes: [],
      },
    ]);
  });

  it('[ALE-28] [CA-ALE-16] [IHM-33] [CL-ALE-12] keeps a closed sheet that its outcome refutes, its outcomes one per case with the gap and the category read live', async () => {
    const caseId = await refutedCase();
    const closed = await sheet({ playerId: p01, status: 'closed' });
    const open = await sheet({ playerId: p02 });
    const closedSection = await tradeSection(closed);
    const openSection = await tradeSection(open);
    const onCase = await insertDetectedEvent(db, { playerId: p01, overrides: { caseId } });
    const sameCase = await insertDetectedEvent(db, { playerId: p01, overrides: { caseId } });
    const withoutCase = await insertDetectedEvent(db, { playerId: p01 });
    const alsoWithoutCase = await insertDetectedEvent(db, { playerId: p01 });
    const onOpen = await insertDetectedEvent(db, { playerId: p02 });
    // The later event of the case is placed and its outcome recorded first: the earliest event
    // wins. Each of the two events without a case keeps its own outcome.
    const placements = [
      [sameCase.id, closedSection.id],
      [onCase.id, closedSection.id],
      [withoutCase.id, closedSection.id],
      [alsoWithoutCase.id, closedSection.id],
      [onOpen.id, openSection.id],
    ] as const;
    for (const [playerEventId, sectionId] of placements) {
      const placed = await insertSheetEvent(db, { sectionId, playerEventId });
      await insertSheetOutcome(db, { sheetEventId: placed.id });
    }

    const history = await list(db);

    expect({
      closed: history.closed.map((line) => [line.number, line.outcomes]),
      open: history.open.map((line) => [line.number, line.outcomes]),
    }).toStrictEqual({
      closed: [
        [
          closed,
          [
            {
              eventId: onCase.id,
              caseId,
              gap: REFUTED_GAP,
              gapStatus: 'final',
              category: 'refuted',
            },
            ...[withoutCase, alsoWithoutCase].map((event) => ({
              eventId: event.id,
              caseId: null,
              gap: null,
              gapStatus: null,
              category: null,
            })),
          ],
        ],
      ],
      open: [[open, []]],
    });
  });

  it('[ALE-28] [CA-ALE-16] offers no read that deletes or rewrites a sheet', () => {
    expect(
      Object.keys(alerts).filter((name) => /delete|remove|rewrite/iu.test(name)),
    ).toStrictEqual([]);
  });

  it('[ALE-28] [IHM-19] [IHM-33] [CL-IHM-22] lists the open sheets nearest tip-off first, ties by number, then those with no known game, the most recently produced first', async () => {
    const [first = 0, second = 0] = gameIds;
    const late = await sheet({ playerId: p01, gameId: second });
    const soon = await sheet({ playerId: p02, gameId: first, producedAt: -5 });
    const soonToo = await sheet({ playerId: p01, gameId: first, producedAt: 3, isLate: true });
    const soonLast = await sheet({ playerId: p02, gameId: first });
    const unknownNew = await sheet({ playerId: p02, producedAt: 1 });
    const unknownNewToo = await sheet({ playerId: p01, producedAt: 1 });
    // The oldest has the highest number: the number alone gives another order.
    const unknownOld = await sheet({ playerId: p01, producedAt: -4 });
    const closed = await sheet({ playerId: p01, gameId: first, status: 'closed' });
    const expected = [soon, soonToo, soonLast, late, unknownNewToo, unknownNew, unknownOld];

    const history = await list(db);

    expect(numbers(history.open)).toStrictEqual(expected);
    expect(numbers(history.closed)).toStrictEqual([closed]);
    expect(numbers(await openSheets(db))).toStrictEqual(expected);
    expect(history.open.at(-1)?.expectedGame).toMatchObject({
      state: 'unknown',
      gameId: null,
      scheduledStartAt: null,
      isStartTimeTbd: false,
      unknownReason: 'schedule_not_published',
    });
  });

  it('[ALE-15] [ALE-28] [CL-STA-14] gives the flag of the current entry on the line of an open sheet, in the history and in the open sheets', async () => {
    const [first = 0, second = 0] = gameIds;
    const flagged = await sheet({ playerId: p01, gameId: first });
    const plain = await sheet({ playerId: p02, gameId: second });
    await db
      .update(alertSheetExpectedGames)
      .set({ isStartTimeTbd: true })
      .where(eq(alertSheetExpectedGames.alertSheetId, flagged));

    const history = await list(db);
    const open = await openSheets(db);

    expect([flagOf(history.open, flagged), flagOf(history.open, plain)]).toStrictEqual([
      true,
      false,
    ]);
    expect([flagOf(open, flagged), flagOf(open, plain)]).toStrictEqual([true, false]);
  });

  it('[ALE-28] [IHM-33] lists the closed and the canceled sheets the most recently produced first, ties by number, the highest first', async () => {
    const [first = 0, second = 0] = gameIds;
    // The oldest sheet has the highest number and the earliest game, so that only the
    // production instant, then the number, gives the order.
    const sheetsOf = async (state: Pick<SheetShape, 'status' | 'cancellationReason'>) => {
      const shape = { ...state, playerId: p01, producedAt: 2 };
      const newest = await sheet({ ...shape, gameId: second, isLate: true });
      const newestToo = await sheet({ ...shape, playerId: p02 });
      const oldest = await sheet({ ...shape, gameId: first, producedAt: -3 });
      return [newestToo, newest, oldest];
    };
    const closed = await sheetsOf({ status: 'closed' });
    const canceled = await sheetsOf({
      status: 'canceled',
      cancellationReason: 'attachment_corrected',
    });

    const history = await list(db);

    expect(numbers(history.closed)).toStrictEqual(closed);
    expect(numbers(history.canceled)).toStrictEqual(canceled);
  });

  it('[ALE-28] [IHM-33] filters the history by player, type, verdict at issue, period and late mark', async () => {
    const ofP01 = await sheet({ playerId: p01, verdict: 'probable', producedAt: 0 });
    const ofP02 = await sheet({ playerId: p02, isLate: true, producedAt: 2 });
    const withTrade = await sheet({ playerId: p02, producedAt: 4, status: 'closed' });
    const { id: tradeSectionId } = await tradeSection(withTrade);
    await insertSheetSnapshot(db, {
      owner: { sectionId: tradeSectionId },
      overrides: { verdictLevel: 'probable' },
    });
    const { id: pending } = await sheetWithoutProfile('pending', 6);

    expect({
      none: await kept(db, {}),
      player: await kept(db, { playerId: p02 }),
      type: await kept(db, { eventTypeId: TRADE_REQUEST }),
      probable: await kept(db, { verdict: 'probable' }),
      possible: await kept(db, { verdict: 'possible' }),
      period: await kept(db, { period: { from: instantAt(2), to: instantAt(6) } }),
      late: await kept(db, { lateOnly: true }),
      notOnlyLate: await kept(db, { lateOnly: false }),
      together: await kept(db, { playerId: p02, lateOnly: true, verdict: 'possible' }),
    }).toStrictEqual({
      none: [ofP01, ofP02, withTrade, pending],
      player: [ofP02, withTrade],
      type: [withTrade],
      probable: [ofP01],
      possible: [ofP02, withTrade],
      period: [ofP02, withTrade],
      late: [ofP02],
      notOnlyLate: [ofP01, ofP02, withTrade, pending],
      together: [ofP02],
    });
    const { open } = await list(db, { playerId: p01 });
    expect(open.find((line) => line.number === pending)).toMatchObject({
      issuedProfile: null,
      expectedGame: null,
      eventTypes: [{ id: 'media-storm' }],
    });
  });

  it('[IHM-33] [CL-ALE-27] keeps under a verdict filter the sheets whose frozen profile has that level, and never one without a profile, whether it waits for it or was frozen without one', async () => {
    await sheetWithoutProfile('pending');
    const { sectionId } = await sheetWithoutProfile('frozen');
    // The trend of the type, all that such a section holds, is no verdict at issue.
    await insertSheetSnapshot(db, {
      owner: { sectionId },
      overrides: { kind: 'trend', playerCount: 6, verdictLevel: 'probable' },
    });
    const inconclusive = await sheet({ playerId: p01, verdict: 'inconclusive' });
    const possible = await sheet({ playerId: p01 });

    expect({
      inconclusive: await kept(db, { verdict: 'inconclusive' }),
      possible: await kept(db, { verdict: 'possible' }),
      probable: await kept(db, { verdict: 'probable' }),
    }).toStrictEqual({ inconclusive: [inconclusive], possible: [possible], probable: [] });
  });

  it('[ALE-28] [IHM-33] sets no limit where a bound of the period is open, the start given included and the end excluded', async () => {
    const longAgo = await sheet({ playerId: p01, producedAt: -FAR_HOURS });
    const atBound = await sheet({ playerId: p01 });
    const farAhead = await sheet({ playerId: p01, producedAt: FAR_HOURS });

    expect({
      openStart: await kept(db, { period: { from: null, to: instantAt(0) } }),
      openEnd: await kept(db, { period: { from: instantAt(0), to: null } }),
    }).toStrictEqual({ openStart: [longAgo], openEnd: [atBound, farAhead] });
  });

  it('[CL-ALE-27] says that a profile is being computed only while the initial section waits for it, never for a section frozen without a profile', async () => {
    const { id: pending } = await sheetWithoutProfile('pending');
    const { id: withoutProfile } = await sheetWithoutProfile('frozen');
    // Its later section waits for its own profile, which the line does not show.
    await insertSheetSection(db, {
      alertSheetId: withoutProfile,
      overrides: { kind: 'later_event', eventTypeId: TRADE_REQUEST, ...PENDING },
    });
    const withProfile = await sheet({ playerId: p01 });

    const { open } = await list(db);

    expect(
      open
        .toSorted((a, b) => a.number - b.number)
        .map((line) => [line.number, line.isProfilePending, line.issuedProfile?.validCount]),
    ).toStrictEqual([
      [pending, true, undefined],
      [withoutProfile, false, undefined],
      [withProfile, false, 7],
    ]);
  });

  it('sends as many statements for thirty open and thirty closed sheets as for three of each, in the history and the open sheets', async () => {
    const [gameId = 0] = gameIds;
    const addSheets = async (count: number) => {
      for (let index = 0; index < count; index += 1) {
        await sheet({ playerId: p01, gameId });
        await sheet({ playerId: p02, status: 'closed' });
      }
    };
    await addSheets(FEW_SHEETS);
    const statements = statementCounter(db);
    const countOf = async (read: () => Promise<unknown>) => {
      const before = statements();
      await read();
      return statements() - before;
    };
    const forFew = [await countOf(async () => list(db)), await countOf(async () => openSheets(db))];
    await addSheets(MANY_SHEETS - FEW_SHEETS);

    const forMany = [
      await countOf(async () => list(db)),
      await countOf(async () => openSheets(db)),
    ];

    expect(forFew.every((count) => count > 0)).toBe(true);
    expect(forMany).toStrictEqual(forFew);
  });

  it('[ALE-24] [ALE-28] lists the late sheets whatever their state, the most recently produced first', async () => {
    const [first = 0, second = 0] = gameIds;
    const late = { playerId: p01, isLate: true };
    const lateOpen = await sheet({ ...late, gameId: second, producedAt: -2 });
    const lateClosed = await sheet({ ...late, status: 'closed', producedAt: 1 });
    const lateOldest = await sheet({ ...late, gameId: first, producedAt: -3 });
    await sheet({ playerId: p01, producedAt: 3 });

    expect(numbers(await lateSheets(db))).toStrictEqual([lateClosed, lateOpen, lateOldest]);
  });

  it('[ALE-03] [IHM-32] gives the sheet an event is on, with its state and late mark, and none for an event on no sheet', async () => {
    const number = await sheet({
      playerId: p01,
      status: 'canceled',
      cancellationReason: 'event_no_longer_applies',
      isLate: true,
    });
    const other = await sheet({ playerId: p02 });
    const section = await tradeSection(number);
    const otherSection = await tradeSection(other);
    const placed = await insertDetectedEvent(db, { playerId: p01 });
    const unplaced = await insertDetectedEvent(db, { playerId: p01 });
    const elsewhere = await insertDetectedEvent(db, { playerId: p02 });
    await insertSheetEvent(db, { sectionId: section.id, playerEventId: placed.id });
    await insertSheetEvent(db, { sectionId: otherSection.id, playerEventId: elsewhere.id });

    await expect(sheetOfEvent(db, placed.id)).resolves.toStrictEqual({
      number,
      status: 'canceled',
      cancellationReason: 'event_no_longer_applies',
      isLate: true,
    });
    await expect(sheetOfEvent(db, unplaced.id)).resolves.toBeNull();
  });
});
