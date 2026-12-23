import { asc, eq, inArray, notInArray, TransactionRollbackError } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  caseHistoryEntries,
  caseManualDecisions,
  caseReviewFlags,
  cases,
  caseTriggeredCriteria,
  createTestDatabase,
  events,
  games,
  signalRollbacksAsAnotherCopy,
} from '@/lib/db';
import { err, ok } from '@/lib/result';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertDetectedEvent,
  insertHistoricalEvent,
  insertPlayer,
  MEDIA_STORM,
  profiledPlayer,
} from '@/lib/testing';
import { fixedClock, gameDay, installFakeClock, toEpochMs } from '@/lib/time';

import { writePlayerCases } from './case-store';

import type { PlayerCaseResults } from './case-store';
import type { CaseRow, RegroupingReactions } from './types';
import type { Database } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { CaseId, EvaluatedCase, PlayerEventId } from '@/lib/stats-engine';
import type { EventRow, ProfiledPlayer } from '@/lib/testing';

const START = toEpochMs(Date.UTC(2026, 10, 25, 9));
const LATER = toEpochMs(Date.UTC(2026, 10, 26, 9));
const MINUTE_MS = 60_000;
const REFERENCE_AT = toEpochMs(Date.UTC(2025, 0, 10, 8));

type EventIds = readonly [PlayerEventId, ...PlayerEventId[]];

/** A media storm case awaiting its game, holding `eventIds`. */
function awaiting(eventIds: EventIds, overrides: Partial<EvaluatedCase> = {}): EvaluatedCase {
  return {
    eventTypeId: MEDIA_STORM,
    eventIds,
    origin: 'historical',
    referenceInstantAt: REFERENCE_AT,
    referenceInstantOrigin: 'date_only',
    status: 'awaiting_game',
    statusReason: 'game_not_played_yet',
    measuredGameId: null,
    teamGamesMissedBefore: null,
    playingTimeThresholdMinutes: null,
    measuredMinutes: null,
    hasRoundedMinutes: null,
    measuredGameScore: null,
    performanceIndex: null,
    baseline: null,
    normalizedGap: null,
    gapStatus: null,
    triggeredCriteria: [],
    opponentStrengthNotEvaluable: false,
    stakesNotEvaluable: false,
    decision: null,
    statusWithoutDecision: null,
    reviewFlags: [],
    isCoOccurring: false,
    coOccurringTypeIds: [],
    ...overrides,
  };
}

/** A media storm case measured on `gameId`, holding `eventIds`, with a final gap of 1.25. */
function measured(
  gameId: number,
  eventIds: EventIds,
  overrides: Partial<EvaluatedCase> = {},
): EvaluatedCase {
  const baseline = { season: '2024-25', phase: 'regular_season', gameCount: 20 } as const;
  return awaiting(eventIds, {
    status: 'measured',
    statusReason: null,
    measuredGameId: gameId,
    teamGamesMissedBefore: 0,
    playingTimeThresholdMinutes: 17.5,
    measuredMinutes: 34.25,
    hasRoundedMinutes: false,
    measuredGameScore: 21.4,
    performanceIndex: 0.625,
    baseline: { ...baseline, mean: 0.5, standardDeviation: 0.1, status: 'final', isPartial: false },
    normalizedGap: 1.25,
    gapStatus: 'final',
    ...overrides,
  });
}

/** The case ids a write gave, none when it failed. */
const idsOf = <E>(written: Result<readonly CaseId[], E>): readonly CaseId[] =>
  written.ok ? written.value : [];

/** A stored media storm case awaiting its game, to which a test adds its player and game. */
const STORED_CASE = {
  eventTypeId: MEDIA_STORM,
  origin: 'historical',
  status: 'awaiting_game',
  statusReason: 'game_not_played_yet',
  referenceInstantOrigin: 'known_in_advance',
} as const;

/**
 * A reaction that records its call in `calls`, with the emptied case and the events of the
 * surviving case as it reads them, and gives `answer`.
 */
function recording(
  calls: unknown[],
  name: string,
  answer: Result<undefined, string> = ok(undefined),
): RegroupingReactions<string> {
  return async (tx, regrouping) => {
    const { emptiedCaseId, survivingCaseId } = regrouping;
    const [emptied] = await tx.select().from(cases).where(eq(cases.id, emptiedCaseId));
    const joined = await tx
      .select({ id: events.id })
      .from(events)
      .where(eq(events.caseId, survivingCaseId))
      .orderBy(asc(events.id));
    calls.push({ name, regrouping, emptied, joined: joined.map(({ id }) => id) });
    return answer;
  };
}

/** A reaction that writes a history row on the surviving case. */
const writing: RegroupingReactions<string> = async (tx, { survivingCaseId }) => {
  await tx
    .insert(caseHistoryEntries)
    .values({ caseId: survivingCaseId, status: 'measured', cause: 'new_cases' });
  return ok(undefined);
};

/** A reaction that writes, then asks itself for the rollback of the write: a bug. */
const rollingBack: RegroupingReactions<string> = async (tx, { survivingCaseId }) => {
  await tx
    .insert(caseHistoryEntries)
    .values({ caseId: survivingCaseId, status: 'measured', cause: 'new_cases' });
  return tx.rollback();
};

describe('the writer of a player’s evaluated cases', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let world: ProfiledPlayer;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(START));
    world = await profiledPlayer(db);
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** The profiled player's case `index`, its measured game and its one event. */
  function profiled(index: number): Readonly<{ row: CaseRow; gameId: number; event: EventRow }> {
    const row = world.cases.at(index);
    const event = world.events.find(({ caseId }) => caseId === (row?.id ?? null));
    const gameId = row?.measuredGameId ?? undefined;
    if (row === undefined || event === undefined || gameId === undefined) {
      throw new Error(`The profiled case ${String(index)}`);
    }
    return { row, gameId, event };
  }

  /** What a write of the tests may set besides its cases: the reactions, the precedences and the cause. */
  type WriteOptions = Partial<Pick<PlayerCaseResults, 'precedences' | 'cause'>> &
    Readonly<{ reactions?: readonly RegroupingReactions<string>[] }>;

  /** Writes `evaluated` for the profiled player, in a transaction of its own. */
  async function write(evaluated: readonly EvaluatedCase[], options: WriteOptions = {}) {
    const { reactions = [], precedences = new Map(), cause = 'recalculation' } = options;
    const results = { playerId: world.player.id, cases: evaluated, precedences, cause };
    return db.transaction(async (tx) => writePlayerCases(tx, results, reactions));
  }

  async function caseOf(caseId: CaseId = 0): Promise<CaseRow | undefined> {
    const [row] = await db.select().from(cases).where(eq(cases.id, caseId));
    return row;
  }

  async function eventOf(eventId: number): Promise<EventRow | undefined> {
    const [row] = await db.select().from(events).where(eq(events.id, eventId));
    return row;
  }

  /** The game that no case of the profiled player has, the earliest after `rank` others. */
  async function freeGame(rank = 0): Promise<Readonly<{ id: number; tipOff: number }>> {
    const taken = world.cases.flatMap(({ measuredGameId }) => measuredGameId ?? []);
    const [game] = await db
      .select()
      .from(games)
      .where(notInArray(games.id, taken))
      .orderBy(asc(games.scheduledStartAt), asc(games.id))
      .limit(1)
      .offset(rank);
    return { id: game?.id ?? 0, tipOff: game?.scheduledStartAt.getTime() ?? 0 };
  }

  /**
   * The instant `minutes` after the profiled player's last event was recorded: the
   * database's clock records his events, so the tests date theirs from them.
   */
  function recordedAt(minutes: number): Date {
    const last = Math.max(...world.events.map(({ createdAt }) => createdAt.getTime()));
    return new Date(last + minutes * MINUTE_MS);
  }

  /** How many history rows, flags, decisions and criteria the case `caseId` has. */
  async function childCounts(caseId: number): Promise<readonly number[]> {
    const tables = [
      caseHistoryEntries,
      caseReviewFlags,
      caseManualDecisions,
      caseTriggeredCriteria,
    ];
    const rows = tables.map(async (table) =>
      db.select({ id: table.id }).from(table).where(eq(table.caseId, caseId)),
    );
    const counted = await Promise.all(rows);
    return counted.map(({ length }) => length);
  }

  /** The profiled player's birthday that `game` derives, a calendar-derived event of the case `caseId`. */
  async function insertBirthday(
    game: Readonly<{ id: number; tipOff: number }>,
    caseId: CaseId,
  ): Promise<void> {
    await db.insert(events).values({
      playerId: world.player.id,
      eventTypeId: BIRTHDAY,
      sheetEventTypeId: BIRTHDAY,
      sheetVersionNumber: 1,
      origin: 'calendar',
      derivedGameId: game.id,
      caseId,
      description: 'The player plays on his birthday.',
      referenceDateOn: gameDay(toEpochMs(game.tipOff)),
    });
  }

  it('[SEN-05] [CL-VUE-03] [SUI-04] moves an event to the stored case of its new game, its origin and creation instant unchanged, rather than to the case of an earlier-recorded event, and deletes the emptied case with its rows', async () => {
    const kept = profiled(0);
    const emptied = profiled(1);
    const caseId = emptied.row.id;
    // The event of the emptied case is recorded first: the case of the game still wins.
    const emptiedAt = new Date(kept.event.createdAt.getTime() - MINUTE_MS);
    await db.update(events).set({ createdAt: emptiedAt }).where(eq(events.id, emptied.event.id));
    await db.insert(caseHistoryEntries).values({ caseId, status: 'measured', cause: 'new_cases' });
    await db
      .insert(caseReviewFlags)
      .values({ caseId, flag: 'ejection', measuredGameId: emptied.gameId });
    await db.insert(caseManualDecisions).values({
      caseId,
      kind: 'exclude',
      exclusionReason: 'playing_time',
      previousStatus: 'measured',
      measuredGameId: emptied.gameId,
    });
    await db.insert(caseTriggeredCriteria).values({
      caseId,
      criterion: 'playing_time_too_low',
      triggeringValues: { minutes: 14, threshold: 17.5 },
    });

    const written = await write([
      measured(kept.gameId, [kept.event.id, emptied.event.id], { origin: 'tracked' }),
    ]);

    expect(written).toStrictEqual(ok([kept.row.id]));
    expect(await caseOf(kept.row.id)).toMatchObject({
      origin: kept.row.origin,
      createdAt: kept.row.createdAt,
      measuredMinutes: 34.25,
      measuredGameScore: 21.4,
      baselineMean: 0.5,
      normalizedGap: 1.25,
      computedAt: new Date(START),
    });
    expect([await eventOf(emptied.event.id), await eventOf(kept.event.id)]).toMatchObject([
      { caseId: kept.row.id, rowVersion: emptied.event.rowVersion + 1 },
      { caseId: kept.row.id, rowVersion: kept.event.rowVersion },
    ]);
    expect(await caseOf(caseId)).toBeUndefined();
    expect(await childCounts(caseId)).toStrictEqual([0, 0, 0, 0]);
  });

  it('[SEN-06] [CL-VUE-03] keeps the case of the earliest-recorded event of a group whose game has no case of its type for the player, else makes a new one, and leaves the cases of another player or type on that game as they are', async () => {
    const moved = profiled(2);
    const split = profiled(3);
    const later = await insertHistoricalEvent(db, {
      playerId: world.player.id,
      originImportId: world.imported.id,
      overrides: { caseId: split.row.id, createdAt: recordedAt(1) },
    });
    const game = await freeGame();
    await insertCalendarType(db);
    const stranger = await insertPlayer(db, { source: 'p02' });
    const [foreign, birthday] = await db
      .insert(cases)
      .values([
        { ...STORED_CASE, playerId: stranger.id, measuredGameId: game.id },
        {
          ...STORED_CASE,
          playerId: world.player.id,
          eventTypeId: BIRTHDAY,
          measuredGameId: game.id,
        },
      ])
      .returning();
    await insertBirthday(game, birthday?.id ?? 0);

    const written = await write([
      measured(game.id, [moved.event.id]),
      measured(split.gameId, [split.event.id]),
      awaiting([later.id]),
    ]);

    const created = idsOf(written)[2];
    expect(idsOf(written)).toStrictEqual([moved.row.id, split.row.id, created]);
    expect(await caseOf(moved.row.id)).toMatchObject({ measuredGameId: game.id });
    expect(await caseOf(created)).toMatchObject({
      origin: 'historical',
      createdAt: recordedAt(1),
      status: 'awaiting_game',
      measuredGameId: null,
    });
    expect(await eventOf(later.id)).toMatchObject({ caseId: created });
    const others = [await caseOf(foreign?.id), await caseOf(birthday?.id)];
    expect(others).toStrictEqual([foreign, birthday]);
  });

  it('[CL-VUE-03] takes, of two events recorded at the same instant, the one stored first as the earliest-recorded event of their group', async () => {
    const [first, second] = [profiled(5), profiled(6)];
    // Updated in reverse order, the table then holds the second event's row before the first's.
    for (const { event } of [second, first]) {
      await db
        .update(events)
        .set({ createdAt: recordedAt(1) })
        .where(eq(events.id, event.id));
    }
    const game = await freeGame();

    const written = await write([measured(game.id, [second.event.id, first.event.id])]);

    expect(written).toStrictEqual(ok([first.row.id]));
    expect(await caseOf(second.row.id)).toBeUndefined();
  });

  it('[SEN-05] [CL-VUE-03] keeps two events of one type whose walks reached no game each in its own stored case', async () => {
    const [one, other] = [profiled(0), profiled(1)];
    const noGame = { status: 'not_measurable', statusReason: 'no_game_within_window' } as const;
    const results = [awaiting([one.event.id], noGame), awaiting([other.event.id], noGame)];
    await write(results);

    const written = await write(results);

    expect(written).toStrictEqual(ok([one.row.id, other.row.id]));
    expect([await eventOf(one.event.id), await eventOf(other.event.id)]).toMatchObject([
      { caseId: one.row.id },
      { caseId: other.row.id },
    ]);
    expect([await caseOf(one.row.id), await caseOf(other.row.id)]).toMatchObject([
      { measuredGameId: null, status: 'not_measurable' },
      { measuredGameId: null, status: 'not_measurable' },
    ]);
  });

  it('[CL-VUE-03] [SUI-04] gives a group whose game has no case the case of its earliest-recorded event, to the group that recorded it first, else a new case with that event’s origin and creation instant', async () => {
    const joined = profiled(2);
    const earliest = profiled(3);
    const split = profiled(4);
    // The event of the fourth profiled case, recorded after the third's, is dated before it.
    const earliestAt = new Date(joined.event.createdAt.getTime() - MINUTE_MS);
    await db.update(events).set({ createdAt: earliestAt }).where(eq(events.id, earliest.event.id));
    const options = { playerId: world.player.id, originImportId: world.imported.id };
    const splitOff = await insertHistoricalEvent(db, {
      ...options,
      overrides: { caseId: split.row.id, createdAt: recordedAt(1) },
    });
    const historical = await insertHistoricalEvent(db, {
      ...options,
      overrides: { createdAt: recordedAt(2) },
    });
    const detected = await insertDetectedEvent(db, {
      playerId: world.player.id,
      overrides: { createdAt: recordedAt(3) },
    });
    const [first, second, third] = [await freeGame(), await freeGame(1), await freeGame(2)];

    const written = await write([
      measured(first.id, [joined.event.id, earliest.event.id]),
      measured(second.id, [splitOff.id]),
      measured(third.id, [split.event.id]),
      awaiting([detected.id, historical.id]),
    ]);

    const [, splitCase, , mixedCase] = idsOf(written);
    expect(idsOf(written)).toStrictEqual([earliest.row.id, splitCase, split.row.id, mixedCase]);
    expect(await caseOf(joined.row.id)).toBeUndefined();
    expect([await eventOf(joined.event.id), await eventOf(earliest.event.id)]).toMatchObject([
      { caseId: earliest.row.id },
      { caseId: earliest.row.id },
    ]);
    const rows = [earliest.row.id, splitCase, split.row.id, mixedCase].map(async (id) =>
      caseOf(id),
    );
    expect(await Promise.all(rows)).toMatchObject([
      { measuredGameId: first.id, createdAt: earliest.row.createdAt },
      { origin: 'historical', createdAt: recordedAt(1), measuredGameId: second.id },
      { measuredGameId: third.id },
      { origin: 'historical', createdAt: recordedAt(2), measuredGameId: null },
    ]);
  });

  it('[CL-SUI-16] [CL-VUE-03] runs the regrouping reactions in order once the event has joined, while the emptied case is as it was, then deletes it, and deletes a case of the player it finds with no event without a reaction', async () => {
    const kept = profiled(0);
    const emptied = profiled(1);
    const stranger = await insertPlayer(db, { source: 'p02' });
    const [orphan, foreign] = await db
      .insert(cases)
      .values([
        { ...STORED_CASE, playerId: world.player.id },
        { ...STORED_CASE, playerId: stranger.id },
      ])
      .returning();
    const calls: unknown[] = [];

    const written = await write([measured(kept.gameId, [kept.event.id, emptied.event.id])], {
      reactions: [recording(calls, 'notifications'), recording(calls, 'tracking')],
    });

    expect(written.ok).toBe(true);
    const regrouping = { emptiedCaseId: emptied.row.id, survivingCaseId: kept.row.id };
    const joined = [kept.event.id, emptied.event.id];
    expect(calls).toStrictEqual(
      ['notifications', 'tracking'].map((name) => ({
        name,
        regrouping: { ...regrouping, emptiedEventIds: [emptied.event.id] },
        emptied: emptied.row,
        joined,
      })),
    );
    const remaining = [emptied.row.id, orphan?.id, foreign?.id].map(async (id) => caseOf(id));
    expect(await Promise.all(remaining)).toStrictEqual([undefined, undefined, foreign]);
  });

  it('[CL-SUI-16] [CL-VUE-03] gives an emptied case whose events join two cases the surviving case its earliest-recorded event joined', async () => {
    const [first, emptied, second] = [profiled(0), profiled(2), profiled(1)];
    const later = await insertHistoricalEvent(db, {
      playerId: world.player.id,
      originImportId: world.imported.id,
      overrides: { caseId: emptied.row.id, createdAt: recordedAt(1) },
    });
    const calls: unknown[] = [];

    await write(
      [
        measured(second.gameId, [second.event.id, later.id]),
        measured(first.gameId, [first.event.id, emptied.event.id]),
      ],
      { reactions: [recording(calls, 'notifications')] },
    );

    const regrouping = { emptiedCaseId: emptied.row.id, survivingCaseId: first.row.id };
    expect(calls).toMatchObject([{ regrouping }]);
  });

  it('[SEN-36] [CL-SUI-16] runs the reactions over the cases that one write empties in ascending id, whatever the order of their rows', async () => {
    const [kept, lower, higher] = [profiled(0), profiled(1), profiled(2)];
    expect([kept.row.id < lower.row.id, lower.row.id < higher.row.id]).toStrictEqual([true, true]);
    // A later baseline season puts the lower id's row after the other, in the index of the
    // player's seasons and, as a new row version, in the table: either scan meets it last.
    await db.update(cases).set({ baselineSeason: '2030-31' }).where(eq(cases.id, lower.row.id));
    const calls: unknown[] = [];

    await write([measured(kept.gameId, [kept.event.id, lower.event.id, higher.event.id])], {
      reactions: [recording(calls, 'notifications')],
    });

    const regroupings = [lower, higher].map(({ row }) => ({
      regrouping: { emptiedCaseId: row.id, survivingCaseId: kept.row.id },
    }));
    expect(calls).toMatchObject(regroupings);
    const remaining = [lower, higher].map(async ({ row }) => caseOf(row.id));
    expect(await Promise.all(remaining)).toStrictEqual([undefined, undefined]);
  });

  it('[CL-SUI-16] stops at a failed reaction and rolls every write back, the earlier reactions’ included', async () => {
    const kept = profiled(0);
    const emptied = profiled(1);
    const calls: unknown[] = [];
    const reactions = [
      writing,
      recording(calls, 'failing', err('refused')),
      recording(calls, 'never'),
    ];

    signalRollbacksAsAnotherCopy(db);
    const written = await write([measured(kept.gameId, [kept.event.id, emptied.event.id])], {
      reactions,
    });

    expect(written).toStrictEqual(err('refused'));
    expect(calls).toMatchObject([{ name: 'failing' }]);
    expect([await caseOf(emptied.row.id), await caseOf(kept.row.id)]).toStrictEqual([
      emptied.row,
      kept.row,
    ]);
    expect(await eventOf(emptied.event.id)).toStrictEqual(emptied.event);
    expect(await childCounts(kept.row.id)).toStrictEqual([0, 0, 0, 0]);
  });

  it('[CL-SUI-16] throws, as a bug, a rollback that a reaction asks for itself', async () => {
    const kept = profiled(0);
    const emptied = profiled(1);
    const written = write([measured(kept.gameId, [kept.event.id, emptied.event.id])], {
      reactions: [rollingBack],
    });

    await expect(written).rejects.toThrow(TransactionRollbackError);
  });

  it('[IMP-18] [CA-IMP-10] [CL-IMP-17] writes each historical event’s precedence with its case, to verify, then classified', async () => {
    const { row, gameId, event } = profiled(0);

    await write([awaiting([event.id], { statusReason: 'precedence_to_verify' })], {
      precedences: new Map([[event.id, 'to_verify']]),
    });
    const toVerify = await eventOf(event.id);
    await write([measured(gameId, [event.id])], {
      precedences: new Map([[event.id, 'established']]),
    });

    expect(toVerify).toMatchObject({ caseId: row.id, precedence: 'to_verify' });
    expect(await eventOf(event.id)).toMatchObject({ caseId: row.id, precedence: 'established' });
  });

  it('[CL-IMP-17] [CA-IMP-10] [SEN-36] changes nothing when it writes the same results again', async () => {
    const kept = profiled(0);
    const emptied = profiled(1);
    const detected = await insertDetectedEvent(db, { playerId: world.player.id });
    const results = [
      measured(kept.gameId, [kept.event.id, emptied.event.id], { reviewFlags: ['ejection'] }),
      awaiting([detected.id], { status: 'not_measurable', statusReason: 'no_game_within_window' }),
    ];
    const precedences = new Map([[kept.event.id, 'established' as const]]);
    const eventIds = [kept.event.id, emptied.event.id, detected.id];
    const snapshot = async () => [
      await db.select().from(cases).orderBy(asc(cases.id)),
      await db.select().from(caseHistoryEntries).orderBy(asc(caseHistoryEntries.id)),
      await db.select().from(caseReviewFlags).orderBy(asc(caseReviewFlags.id)),
      await db.select().from(caseTriggeredCriteria).orderBy(asc(caseTriggeredCriteria.id)),
      await db.select().from(events).where(inArray(events.id, eventIds)).orderBy(asc(events.id)),
    ];
    const first = await write(results, { precedences });
    const before = await snapshot();
    const restoreClock = installFakeClock(fixedClock(LATER));

    const second = await write(results, { precedences });
    restoreClock();

    expect(second).toStrictEqual(first);
    expect(await snapshot()).toStrictEqual(before);
  });

  it('[SEN-05] refuses, as a bug, an evaluated case none of whose events is stored', async () => {
    await expect(write([awaiting([999_999])])).rejects.toThrow(
      'The case store found no stored event of the case of event 999999.',
    );
  });
});
