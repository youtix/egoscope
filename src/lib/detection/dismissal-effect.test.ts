import { and, asc, eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  boxScores,
  caseHistoryEntries,
  cases,
  createTestDatabase,
  events,
  followedPlayers,
  games,
} from '@/lib/db';
import { err, ok } from '@/lib/result';
import { createCaseOfDetectedEvent, recalculatedCasesOf } from '@/lib/sensitivity';
import { statsSource } from '@/lib/stats-source';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertDetectedEvent,
  insertEventMark,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { caseReadingOf, decisionEffectOf } from './dismissal-effect';

import type { CaseReading, DecisionEffect } from './dismissal-effect';
import type { Database, Transaction } from '@/lib/db';
import type { RecalculatedCase } from '@/lib/sensitivity';
import type { StatsSourceAccess } from '@/lib/stats-source';
import type { EpochMs } from '@/lib/time';
import type { DecisionInput } from '@/lib/tracking';

// The read takes the source's first season from the shared fake of the statistics source.
vi.mock(import('@/lib/stats-source'), async (importOriginal) => {
  const original = await importOriginal();
  const access = (): StatsSourceAccess => ({ ok: true, source: original.fakeStatsSource() });
  return { ...original, statsSource: vi.fn(access) };
});

const HOUR_MS = 3_600_000;

type PointedGame = NonNullable<CaseReading['pointedGame']>;
type State = Pick<RecalculatedCase, 'status' | 'statusReason'>;
type Counting = RecalculatedCase['counting'];

const GAME_1_START = toEpochMs(Date.UTC(2025, 0, 10));
const GAME_1: PointedGame = { gameId: 1, scheduledStartAt: GAME_1_START };
const GAME_1_LATER = { gameId: 1, scheduledStartAt: toEpochMs(GAME_1_START + HOUR_MS) };
const GAME_2: PointedGame = { gameId: 2, scheduledStartAt: toEpochMs(Date.UTC(2025, 0, 12)) };

const MEASURED: State = { status: 'measured', statusReason: null };
const EXCLUDED: State = { status: 'excluded', statusReason: null };
const NOT_MEASURABLE: State = { status: 'not_measurable', statusReason: 'box_score_unavailable' };
const NOT_PLAYED: State = { status: 'awaiting_game', statusReason: 'game_not_played_yet' };
const PENDING: State = { status: 'awaiting_game', statusReason: 'statistics_pending' };
const TO_VERIFY: State = { status: 'awaiting_game', statusReason: 'dating_to_verify' };

/** The reading of a case that has the measured game `game`. */
function on(game: PointedGame, state: State, counting: Counting = 'counted'): CaseReading {
  return {
    recalculated: {
      caseId: 7,
      eventIds: [3],
      origin: 'tracked',
      counting,
      ...state,
      referenceInstantAt: toEpochMs(GAME_1_START - HOUR_MS),
      measuredGame: game,
      isMeasuredGameEstablished: state.status !== 'awaiting_game',
    },
    pointedGame: game,
  };
}

/** The reading of a counted case without a measured game, which points to `game`, its expected one. */
function expecting(game: PointedGame | null, state: State): CaseReading {
  const { recalculated } = on(GAME_1, state);
  return {
    recalculated: recalculated && { ...recalculated, measuredGame: null },
    pointedGame: game,
  };
}

const NO_ANSWER: CaseReading = { recalculated: null, pointedGame: null };
const EXIT = { effect: 'exit' } as const;
const ENTRY = { effect: 'entry' } as const;
const FROM_GAME_1 = { effect: 'measured_game_change', replacedGameStartAt: GAME_1_START } as const;
const FROM_NO_GAME = { effect: 'measured_game_change', replacedGameStartAt: null } as const;

describe('the effect of a decision on a case', () => {
  /** A row of the comparison: the change in words, its two readings, before and after, and its effect. */
  type Compared = readonly [string, readonly [CaseReading, CaseReading], DecisionEffect | null];

  it.each<Compared>([
    [
      'measured on game 1, then measured apart: exit',
      [on(GAME_1, MEASURED), on(GAME_1, MEASURED, 'measured_apart')],
      EXIT,
    ],
    [
      'awaiting game 1, then kept: exit',
      [on(GAME_1, NOT_PLAYED), on(GAME_1, NOT_PLAYED, 'kept')],
      EXIT,
    ],
    ['measured on game 1, then no case: exit', [on(GAME_1, MEASURED), NO_ANSWER], EXIT],
    [
      'excluded on game 1, then kept: exit',
      [on(GAME_1, EXCLUDED), on(GAME_1, EXCLUDED, 'kept')],
      EXIT,
    ],
    [
      'kept, then awaiting game 1: entry',
      [on(GAME_1, NOT_PLAYED, 'kept'), on(GAME_1, NOT_PLAYED)],
      ENTRY,
    ],
    [
      'measured apart, then awaiting game 1: entry',
      [on(GAME_1, MEASURED, 'measured_apart'), on(GAME_1, NOT_PLAYED)],
      ENTRY,
    ],
    [
      'kept on game 1, then measured on game 2: entry',
      [on(GAME_1, MEASURED, 'kept'), on(GAME_2, MEASURED)],
      ENTRY,
    ],
    [
      'kept, then measured apart: nothing',
      [on(GAME_1, NOT_PLAYED, 'kept'), on(GAME_1, MEASURED, 'measured_apart')],
      null,
    ],
    [
      'kept on game 1, then measured apart on game 2: nothing',
      [on(GAME_1, NOT_PLAYED, 'kept'), on(GAME_2, MEASURED, 'measured_apart')],
      null,
    ],
  ])(
    '[SUI-17] [CL-SUI-10] [CL-DET-15] judges first whether the case is in the counts: %s',
    (_change, [before, after], effect) => {
      expect(decisionEffectOf(before, after)).toStrictEqual(effect);
    },
  );

  it.each<Compared>([
    ['measured on both: change', [on(GAME_1, MEASURED), on(GAME_2, MEASURED)], FROM_GAME_1],
    [
      'measured, then awaiting game 2: change',
      [on(GAME_1, MEASURED), on(GAME_2, PENDING)],
      FROM_GAME_1,
    ],
    [
      'excluded, then measured on game 2: change',
      [on(GAME_1, EXCLUDED), on(GAME_2, MEASURED)],
      FROM_GAME_1,
    ],
    [
      'game 1 expected alone, then measured on game 2: change',
      [expecting(GAME_1, PENDING), on(GAME_2, MEASURED)],
      FROM_GAME_1,
    ],
    [
      'dating to verify with game 1 expected, then awaiting game 2: change',
      [expecting(GAME_1, TO_VERIFY), on(GAME_2, PENDING)],
      FROM_GAME_1,
    ],
    [
      'no game known, then awaiting game 1: change from no game',
      [expecting(null, PENDING), on(GAME_1, PENDING)],
      FROM_NO_GAME,
    ],
    [
      'measured on game 1, then no game known: change',
      [on(GAME_1, MEASURED), expecting(null, PENDING)],
      FROM_GAME_1,
    ],
    [
      'game 1 expected, then measured on it: entry',
      [expecting(GAME_1, PENDING), on(GAME_1, MEASURED)],
      ENTRY,
    ],
    [
      'game 1 with a later start: nothing',
      [on(GAME_1, MEASURED), on(GAME_1_LATER, MEASURED)],
      null,
    ],
  ])(
    '[SUI-17] [CL-SUI-19] judges the game before the status, with the start of the game replaced: %s',
    (_change, [before, after], effect) => {
      expect(decisionEffectOf(before, after)).toStrictEqual(effect);
    },
  );

  it.each<Compared>([
    ['measured, then excluded: exit', [on(GAME_1, MEASURED), on(GAME_1, EXCLUDED)], EXIT],
    [
      'measured, then not measurable: exit',
      [on(GAME_1, MEASURED), on(GAME_1, NOT_MEASURABLE)],
      EXIT,
    ],
    ['excluded, then measured: entry', [on(GAME_1, EXCLUDED), on(GAME_1, MEASURED)], ENTRY],
    [
      'dating to verify, then statistics pending: entry',
      [expecting(GAME_1, TO_VERIFY), on(GAME_1, PENDING)],
      ENTRY,
    ],
    [
      'dating to verify, then excluded: nothing',
      [expecting(GAME_1, TO_VERIFY), on(GAME_1, EXCLUDED)],
      null,
    ],
    [
      'dating to verify, then not measurable: nothing',
      [expecting(GAME_1, TO_VERIFY), on(GAME_1, NOT_MEASURABLE)],
      null,
    ],
    [
      'dating to verify on both sides: nothing',
      [expecting(GAME_1, TO_VERIFY), expecting(GAME_1, TO_VERIFY)],
      null,
    ],
    [
      'not played yet, then statistics pending: nothing',
      [on(GAME_1, NOT_PLAYED), on(GAME_1, PENDING)],
      null,
    ],
    ['measured on both sides: nothing', [on(GAME_1, MEASURED), on(GAME_1, MEASURED)], null],
  ])(
    '[SUI-17] [CL-DET-09] judges the status of a case that stays on game 1: %s',
    (_change, [before, after], effect) => {
      expect(decisionEffectOf(before, after)).toStrictEqual(effect);
    },
  );

  it('[SUI-17] [CL-SUI-10] gives an effect that a decision of the tracking takes as it is', () => {
    const effect = decisionEffectOf(on(GAME_1, MEASURED), on(GAME_2, MEASURED)) ?? EXIT;
    const event = { kind: 'event_dismissed', eventId: 3, decidedAt: GAME_1_START } as const;

    const decision: DecisionInput = { ...event, ...effect };

    expect(decision).toStrictEqual({ ...event, ...FROM_GAME_1 });
  });
});

// 1 July 2025 at noon UTC, after the season of the games: the clock of every read.
const T = toEpochMs(Date.UTC(2025, 6, 1, 12));
const SEASON = '2024-25';
const P01 = leaguePlayerId('p01');
const CONTRACT = 'contract-signing';
const OF_CONTRACT = { eventTypeId: CONTRACT, sheetEventTypeId: CONTRACT } as const;
const INJURED = { injuryReturn: 'yes', injuryReturnOrigin: 'classification' } as const;

/** The query of a reading, of p01 unless it names another player. */
type Query = Partial<Parameters<typeof caseReadingOf>[1]> & Readonly<{ eventId: number }>;

/**
 * A database of the test's own at the clock T, with a type known in advance beside the media
 * storm, the season and p01 with their box scores, and the first two games p01 plays.
 */
async function world() {
  onTestFinished(installFakeClock(fixedClock(T)));
  const { db, close } = await createTestDatabase();
  onTestFinished(close);
  await insertEventType(db);
  await insertEventType(db, { id: CONTRACT, name: 'Contract signing', knownInAdvance: true });
  await insertLeagueSeason(db, SEASON);
  await insertPlayer(db);
  await insertBoxScores(db, { playerId: P01, source: 'p01', season: SEASON });
  const [first, second] = await db
    .select({ gameId: games.id, startAt: games.scheduledStartAt })
    .from(boxScores)
    .innerJoin(games, eq(games.id, boxScores.gameId))
    .where(and(eq(boxScores.playerId, P01), eq(games.season, SEASON)))
    .orderBy(asc(games.scheduledStartAt));
  if (first === undefined || second === undefined) {
    throw new Error('p01 plays two games of the season');
  }
  const pointed = ({ gameId, startAt }: typeof first): PointedGame => ({
    gameId,
    scheduledStartAt: toEpochMs(startAt.getTime()),
  });
  return { db, game1: pointed(first), game2: pointed(second) };
}

/** Writes a detected event of p01, recorded and dated at `at`, with its own case, as the routing does. */
async function routed(db: Database, at: number, overrides: Partial<typeof events.$inferInsert>) {
  const dated = { referenceAt: new Date(at), createdAt: new Date(at) };
  const { id } = await insertDetectedEvent(db, {
    playerId: P01,
    overrides: { ...dated, ...overrides },
  });
  await db.transaction(async (tx) => createCaseOfDetectedEvent(tx, id));
  return id;
}

/** The reading of a case in a transaction of its own. */
async function read(db: Database, query: Query) {
  return db.transaction(async (tx) => caseReadingOf(tx, { playerId: P01, ...query }));
}

/** The reading of a case that is not refused. */
async function readingOf(db: Database, query: Query): Promise<CaseReading> {
  const answer = await read(db, query);
  if (!answer.ok) {
    throw new Error(`The reading was refused: ${answer.error.kind}`);
  }
  return answer.value;
}

/** The dismissal of the event `eventId` assumed at `at`. */
const dismissed = (eventId: number, at: number) => ({
  eventId,
  assumedDismissals: new Map<number, EpochMs | null>([[eventId, toEpochMs(at)]]),
});

/** The statements that `run` sends in its transaction `tx`. */
async function statementsOf(tx: Transaction, run: () => Promise<unknown>) {
  const statements: string[] = [];
  const logQuery = (query: string) => {
    statements.push(query);
  };
  Object.assign(tx._.session, { logger: { logQuery } });
  await run();
  return [...statements];
}

/** The rows that a reading must leave as they are. */
async function rowsOf(db: Database) {
  return {
    cases: await db.select().from(cases).orderBy(asc(cases.id)),
    history: await db.select().from(caseHistoryEntries).orderBy(asc(caseHistoryEntries.id)),
    events: await db.select().from(events).orderBy(asc(events.id)),
  };
}

describe('the reading of a case', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[SUI-17] [CL-SUI-19] points a counted case to its measured game, beside the answer of the recalculation', async () => {
    const { db, game1 } = await world();
    const eventId = await routed(db, game1.scheduledStartAt - 2 * HOUR_MS, {});

    const reading = await read(db, { eventId });
    const answers = await db.transaction(async (tx) =>
      recalculatedCasesOf(tx, { playerId: P01, eventIds: [eventId] }),
    );

    const recalculated = answers.ok ? answers.value.get(eventId) : undefined;
    expect(recalculated).toMatchObject({ counting: 'counted', status: 'measured' });
    expect(reading).toStrictEqual(ok({ recalculated, pointedGame: game1 }));
  });

  it('[SUI-17] [CL-DET-15] [CL-SUI-19] points a case kept a millisecond before its game to that game, its expected one, and measures it apart from the start', async () => {
    const { db, game1 } = await world();
    const eventId = await routed(db, game1.scheduledStartAt - 2 * HOUR_MS, {});

    const kept = await readingOf(db, dismissed(eventId, game1.scheduledStartAt - 1));
    const apart = await readingOf(db, dismissed(eventId, game1.scheduledStartAt));

    expect(kept).toMatchObject({
      recalculated: { counting: 'kept', measuredGame: null },
      pointedGame: game1,
    });
    expect(apart).toMatchObject({
      recalculated: { counting: 'measured_apart' },
      pointedGame: game1,
    });
  });

  it('[SUI-17] [CL-SUI-12] points a case of a type known in advance, its dating to verify, to the game after the instant that its event stores', async () => {
    const { db, game2 } = await world();
    const eventId = await routed(db, game2.scheduledStartAt - 2 * HOUR_MS, OF_CONTRACT);
    await insertEventMark(db, { playerEventId: eventId });

    await expect(readingOf(db, { eventId })).resolves.toMatchObject({
      recalculated: {
        statusReason: 'dating_to_verify',
        measuredGame: null,
        referenceInstantAt: null,
      },
      pointedGame: game2,
    });
  });

  it('[SUI-17] [CL-SUI-19] prefers the measured game to the expected one, for a type known in advance recorded an hour after the start', async () => {
    const { db, game1 } = await world();
    const eventId = await routed(db, game1.scheduledStartAt + HOUR_MS, OF_CONTRACT);

    await expect(readingOf(db, { eventId })).resolves.toMatchObject({
      recalculated: { status: 'measured', measuredGame: game1 },
      pointedGame: game1,
    });
  });

  it('[SUI-17] [CL-SUI-12] [CL-SUI-19] takes the reference instant of a kept case before the one that its event stores', async () => {
    const { db, game1, game2 } = await world();
    const eventId = await routed(db, game1.scheduledStartAt - 2 * HOUR_MS, {});
    const referenceAt = new Date(game2.scheduledStartAt - 2 * HOUR_MS);
    await db.update(events).set({ referenceAt }).where(eq(events.id, eventId));

    await expect(
      readingOf(db, dismissed(eventId, game1.scheduledStartAt - HOUR_MS)),
    ).resolves.toMatchObject({
      recalculated: { counting: 'kept', measuredGame: null },
      pointedGame: game1,
    });
  });

  it('[SUI-17] [CL-SUI-12] gives no game when none is expected after the event, nor when neither the case nor the event has an instant', async () => {
    const { db } = await world();
    const afterSeason = await routed(db, T - HOUR_MS, {});
    const request = await insertRequest(db, { playerId: P01 });
    const { id: originImportId } = await insertImport(db, { request });
    // Dated to the day, months before the first game: an instant made up from it, or from
    // nothing, would find a game.
    const undated = await insertHistoricalEvent(db, {
      playerId: P01,
      originImportId,
      overrides: { ...OF_CONTRACT, referenceDateOn: '2024-06-01' },
    });

    const noneExpected = await readingOf(db, { eventId: afterSeason });
    const noInstant = await readingOf(db, { eventId: undated.id });

    expect(noneExpected).toMatchObject({
      recalculated: { measuredGame: null, referenceInstantAt: T - HOUR_MS },
      pointedGame: null,
    });
    expect(noInstant).toMatchObject({
      recalculated: { measuredGame: null, referenceInstantAt: null },
      pointedGame: null,
    });
  });

  it('[SUI-17] gives no case and no game for the event of another player, and reads neither the event nor a game for it', async () => {
    const { db, game1 } = await world();
    const { id: playerId } = await insertPlayer(db, { source: 'p02' });
    const referenceAt = new Date(game1.scheduledStartAt - 2 * HOUR_MS);
    const { id: eventId } = await insertDetectedEvent(db, { playerId, overrides: { referenceAt } });

    const ofRead = await db.transaction(async (tx) =>
      statementsOf(tx, async () => recalculatedCasesOf(tx, { playerId: P01, eventIds: [eventId] })),
    );
    const ofReading = await db.transaction(async (tx) =>
      statementsOf(tx, async () => caseReadingOf(tx, { playerId: P01, eventId })),
    );

    await expect(read(db, { eventId })).resolves.toStrictEqual(ok(NO_ANSWER));
    expect(ofRead.length).toBeGreaterThan(0);
    expect(ofReading).toStrictEqual(ofRead);
  });

  it('[SUI-17] [CL-DET-09] [CL-DET-15] gives the dismissal of the one event of a case as an exit, before the game or after it, and its reverse as an entry', async () => {
    const { db, game1 } = await world();
    const eventId = await routed(db, game1.scheduledStartAt - 2 * HOUR_MS, {});

    const stored = await readingOf(db, { eventId });
    const beforeGame = await readingOf(db, dismissed(eventId, game1.scheduledStartAt - HOUR_MS));
    const afterGame = await readingOf(db, dismissed(eventId, T));

    const effects = [beforeGame, afterGame].map((reading) => [
      decisionEffectOf(stored, reading),
      decisionEffectOf(reading, stored),
    ]);
    expect(effects).toStrictEqual([
      [EXIT, ENTRY],
      [EXIT, ENTRY],
    ]);
  });

  it('[SUI-17] [CL-DET-09] gives an entry for the dismissal of the event whose context excludes its case, and nothing for that of the other event', async () => {
    const { db, game1 } = await world();
    const injured = await routed(db, game1.scheduledStartAt - 3 * HOUR_MS, INJURED);
    const other = await routed(db, game1.scheduledStartAt - HOUR_MS, {});

    const effectOf = async (eventId: number) =>
      decisionEffectOf(
        await readingOf(db, { eventId }),
        await readingOf(db, dismissed(eventId, T)),
      );

    await expect(effectOf(injured)).resolves.toStrictEqual(ENTRY);
    await expect(effectOf(other)).resolves.toBeNull();
  });

  it('[SUI-17] passes on the refusals of a source that is not configured and of a player who is gone', async () => {
    const { db, game1 } = await world();
    const eventId = await routed(db, game1.scheduledStartAt - 2 * HOUR_MS, {});
    const gone = await insertPlayer(db, { source: 'p03' });
    await db.delete(followedPlayers).where(eq(followedPlayers.id, gone.id));
    vi.mocked(statsSource).mockReturnValueOnce({ ok: false, error: { kind: 'not_configured' } });

    const unconfigured = await read(db, { eventId });
    const ofGone = await read(db, { playerId: gone.id, eventId });

    expect(unconfigured).toStrictEqual(err({ kind: 'not_configured' }));
    expect(ofGone).toStrictEqual(err({ kind: 'player_not_found' }));
  });

  it('[SUI-17] writes nothing and locks nothing: every statement of the reading is a select', async () => {
    const { db, game2 } = await world();
    const eventId = await routed(db, game2.scheduledStartAt - 2 * HOUR_MS, OF_CONTRACT);
    await insertEventMark(db, { playerEventId: eventId });
    const before = await rowsOf(db);

    const sent = await db.transaction(async (tx) =>
      statementsOf(tx, async () => caseReadingOf(tx, { playerId: P01, eventId })),
    );

    const lock = /\bfor (?:no key update|update|key share|share)\b/i;
    expect(sent).toContain('select "reference_at" from "events" where "events"."id" = $1');
    expect(sent.filter((statement) => !statement.startsWith('select '))).toStrictEqual([]);
    expect(sent.filter((statement) => lock.test(statement))).toStrictEqual([]);
    await expect(rowsOf(db)).resolves.toStrictEqual(before);
  });
});
