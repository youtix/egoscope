import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase, events, games } from '@/lib/db';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertAwaitingCase,
  insertBoxScores,
  insertCalendarType,
  insertDetectedEvent,
  insertDetectedTrackedCase,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
  insertTrackedCase,
  leaguePlayerId,
  readInStorageOrder,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { trackedCase, trackedCasesOfPlayer } from './queries';

import type { Database } from '@/lib/db';

// Sunday 8 November 2026, noon in New York: the league's 2026-27 season is played up to the
// 7th, and team 1 plays next on the 10th, the 13th and the 16th (the league's README).
const NOW = toEpochMs(Date.UTC(2026, 10, 8, 17, 0));
// The detected event's reference instant, that morning.
const REFERENCE = new Date(Date.UTC(2026, 10, 8, 12, 0));
const HOUR = 3_600_000;
const P01 = leaguePlayerId('p01');
// 00:00 US Eastern time, 05:00 UTC in November, the deemed start of a game whose time is to
// be determined on its US date (STA-31, CL-STA-14).
const DEEMED_HOUR = 5;
const deemedStartOn = (day: number) => toEpochMs(Date.UTC(2026, 10, day, DEEMED_HOUR));

/** Gives team 1's game of 2026-11-`day` a time to be determined, and reads it back. */
async function toBeDetermined(db: Database, day: number) {
  const { gameId } = await teamOneGameOn(db, `2026-11-${String(day)}`);
  await db
    .update(games)
    .set({ isStartTimeTbd: true, scheduledStartAt: new Date(deemedStartOn(day)) })
    .where(eq(games.id, gameId));
  return gameId;
}

/**
 * Notes in `statements`, in order, the text and parameters of every statement that `db`
 * sends from now on, as the query logger of its session receives them.
 */
function recordStatements(db: Database, statements: string[]): void {
  Object.assign(db._.session, {
    logger: {
      logQuery: (query: string, params: readonly unknown[]) => {
        statements.push(`${query} ${JSON.stringify(params)}`);
      },
    },
  });
}

/**
 * A tracked case of a birthday of `playerId`, P01 unless said otherwise, whose
 * calendar-derived event derives the game `derivedGameId`.
 */
async function calendarCase(db: Database, derivedGameId: number, playerId = P01): Promise<number> {
  await insertCalendarType(db);
  const row = await insertAwaitingCase(db, {
    playerId,
    overrides: {
      eventTypeId: BIRTHDAY,
      referenceInstantOrigin: 'known_in_advance',
      referenceInstantAt: null,
    },
  });
  await db.insert(events).values({
    playerId,
    eventTypeId: BIRTHDAY,
    sheetEventTypeId: BIRTHDAY,
    sheetVersionNumber: 1,
    origin: 'calendar',
    referenceDateOn: '2026-11-13',
    description: 'The player plays on his birthday.',
    derivedGameId,
    caseId: row.id,
  });
  await insertTrackedCase(db, { caseId: row.id });
  return row.id;
}

/** A detected event of the case, recorded now unless `overrides` says otherwise. */
async function detectedOf(
  db: Database,
  caseId: number,
  overrides: Readonly<{ referenceAt: Date; createdAt?: Date }>,
) {
  return insertDetectedEvent(db, {
    playerId: P01,
    overrides: { caseId, createdAt: new Date(NOW), ...overrides },
  });
}

describe('the expected game of a tracked case', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertEventType(db);
    await insertLeagueSeason(db, '2026-27');
    await insertPlayer(db);
    await insertBoxScores(db, { playerId: P01, source: 'p01', season: '2026-27' });
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[CA-SUI-12] [SUI-18] shows the next game as expected once the expected game is postponed, the case still awaiting it', async () => {
    const tracked = await insertDetectedTrackedCase(db, {
      playerId: P01,
      overrides: { referenceInstantAt: REFERENCE },
    });
    const postponed = await teamOneGameOn(db, '2026-11-10');
    const next = await teamOneGameOn(db, '2026-11-13');
    const before = await trackedCase(db, tracked.caseId);
    expect(before?.expectedGame).toStrictEqual(postponed);
    await db.update(games).set({ status: 'postponed' }).where(eq(games.id, postponed.gameId));
    const read = await trackedCase(db, tracked.caseId);
    expect(read?.expectedGame).toStrictEqual(next);
    expect(read?.status).toBe('awaiting_game');
    expect(read?.forecastAtTipOff?.tipOffAt).toBe(next.scheduledStartAt);
  });

  it('[SUI-18] passes over a game of his team that he did not play for the next one', async () => {
    const tracked = await insertDetectedTrackedCase(db, {
      playerId: P01,
      overrides: { referenceInstantAt: REFERENCE },
    });
    const missed = await teamOneGameOn(db, '2026-11-10');
    await db
      .update(games)
      .set({
        status: 'final',
        homeScore: 101,
        awayScore: 99,
        homeLinesPublished: true,
        awayLinesPublished: true,
      })
      .where(eq(games.id, missed.gameId));
    const read = await trackedCase(db, tracked.caseId);
    expect(read?.expectedGame).toStrictEqual(await teamOneGameOn(db, '2026-11-13'));
  });

  it('[SUI-03] [SUI-06] has no expected game, nor recording timing, when no game follows the reference', async () => {
    const tracked = await insertDetectedTrackedCase(db, {
      playerId: P01,
      overrides: { referenceInstantAt: new Date(Date.UTC(2027, 11, 1)) },
    });
    const read = await trackedCase(db, tracked.caseId);
    expect(read).toMatchObject({
      expectedGame: null,
      measuredGame: null,
      recordingTiming: null,
      forecastAtTipOff: null,
    });
  });

  it('[CL-SUI-12] [CL-SUI-14] gives a calendar-derived case its derived game, which a postponement does not move', async () => {
    const derived = await teamOneGameOn(db, '2026-11-13');
    const caseId = await calendarCase(db, derived.gameId);
    await db.update(games).set({ status: 'postponed' }).where(eq(games.id, derived.gameId));
    const read = await trackedCase(db, caseId);
    expect(read?.expectedGame).toStrictEqual(derived);
    expect(read?.recordingTiming).toBe('recorded_in_time');
  });

  it('[SUI-03] [STA-31] [CL-STA-14] gives an expected and a measured game whose time is to be determined with the mark and their deemed start', async () => {
    const expectedId = await toBeDetermined(db, 10);
    const measuredId = await toBeDetermined(db, 13);
    const tracked = await insertDetectedTrackedCase(db, {
      playerId: P01,
      overrides: {
        referenceInstantAt: REFERENCE,
        measuredGameId: measuredId,
        statusReason: 'baseline_building',
      },
    });
    const read = await trackedCase(db, tracked.caseId);
    expect([read?.expectedGame, read?.measuredGame]).toStrictEqual([
      { gameId: expectedId, scheduledStartAt: deemedStartOn(10), isStartTimeTbd: true },
      { gameId: measuredId, scheduledStartAt: deemedStartOn(13), isStartTimeTbd: true },
    ]);
  });

  it('[CL-SUI-14] [STA-31] [CL-STA-14] gives a derived game whose time is to be determined with the mark and its deemed start', async () => {
    const derivedId = await toBeDetermined(db, 16);
    const read = await trackedCase(db, await calendarCase(db, derivedId));
    expect(read?.expectedGame).toStrictEqual({
      gameId: derivedId,
      scheduledStartAt: deemedStartOn(16),
      isStartTimeTbd: true,
    });
  });

  it('[CL-SUI-12] takes the expected game from the earliest-recorded detected event, by creation then id, never a historical one', async () => {
    const request = await insertRequest(db, { playerId: P01 });
    const imported = await insertImport(db, { request });
    const { scheduledStartAt } = await teamOneGameOn(db, '2026-11-10');
    const afterStart = new Date(scheduledStartAt + HOUR);
    const byCreation = await insertAwaitingCase(db, { playerId: P01 });
    await insertHistoricalEvent(db, {
      playerId: P01,
      originImportId: imported.id,
      overrides: { caseId: byCreation.id, createdAt: new Date(NOW - 2 * HOUR) },
    });
    await detectedOf(db, byCreation.id, { referenceAt: afterStart });
    await detectedOf(db, byCreation.id, {
      referenceAt: REFERENCE,
      createdAt: new Date(NOW - HOUR),
    });
    const byId = await insertAwaitingCase(db, { playerId: P01 });
    const first = await detectedOf(db, byId.id, { referenceAt: afterStart });
    await detectedOf(db, byId.id, { referenceAt: REFERENCE });
    // Rewriting the first-recorded event stores it after the other: only its id puts it first.
    await db.update(events).set({ referenceAt: afterStart }).where(eq(events.id, first.id));
    await insertTrackedCase(db, { caseId: byCreation.id });
    await insertTrackedCase(db, { caseId: byId.id });
    const [createdFirst, storedFirst] = await readInStorageOrder(db, async (tx) => [
      await trackedCase(tx, byCreation.id),
      await trackedCase(tx, byId.id),
    ]);
    expect(createdFirst?.expectedGame).toStrictEqual(await teamOneGameOn(db, '2026-11-10'));
    expect(storedFirst?.expectedGame).toStrictEqual(await teamOneGameOn(db, '2026-11-13'));
  });

  it('[SUI-03] reads the cases of a player in as many statements for five detected cases as for one, fewer for a calendar-derived case alone, and one for none', async () => {
    const p02 = leaguePlayerId('p02');
    await insertPlayer(db, { source: 'p02' });
    const statements: string[] = [];
    recordStatements(db, statements);
    const statementsOf = async (playerId: string) => {
      statements.length = 0;
      await trackedCasesOfPlayer(db, playerId);
      return statements.length;
    };
    const none = await statementsOf(P01);
    await insertDetectedTrackedCase(db, {
      playerId: P01,
      overrides: { referenceInstantAt: REFERENCE },
    });
    const one = await statementsOf(P01);
    await Promise.all(
      [1, 2, 3, 4].map(async (hours) =>
        insertDetectedTrackedCase(db, {
          playerId: P01,
          overrides: { referenceInstantAt: new Date(REFERENCE.getTime() + hours * HOUR) },
        }),
      ),
    );
    const five = await statementsOf(P01);
    const derived = await teamOneGameOn(db, '2026-11-13');
    await calendarCase(db, derived.gameId, p02);
    const calendarOnly = await statementsOf(p02);
    await expect(trackedCasesOfPlayer(db, P01)).resolves.toHaveLength(5);
    expect({ none, one, five, calendarOnly }).toStrictEqual({
      none: 1,
      one: 10,
      five: 10,
      calendarOnly: 7,
    });
  });
});
