import { asc, eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished } from 'vitest';

import { boxScores, cases, createTestDatabase, games } from '@/lib/db';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertCalendarType,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  insertTrackedCase,
  MEDIA_STORM,
} from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import {
  holdingTimings,
  isMeasuredGameEstablished,
  isWaiting,
  trackedCaseTimings,
} from './tracked-case-timing';

import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

const SEASON = '2024-25';
const MINUTE_MS = 60_000;
// 1 October 2024 at midnight UTC, before the season: the creation of the first case.
const CREATED = toEpochMs(Date.UTC(2024, 9, 1));

/** The creation of the `index`th case, a minute after the one before. */
const createdAt = (index: number): EpochMs => toEpochMs(CREATED + index * MINUTE_MS);
// A forecast frozen at the start of his game, and one settled without forecast (SUI-09, SUI-10).
const FROZEN = {
  forecastState: 'frozen',
  forecastSource: 'player_profile',
  forecastLevel: 'possible',
  forecastDirection: 'increase',
  announcedMeanGap: 0.85,
  forecastCaseCount: 6,
  forecastProfileConfidence: 'medium',
  forecastFrozenAt: new Date(createdAt(60)),
} as const;
const NONE = {
  forecastState: 'none',
  forecastSource: 'none',
  forecastFrozenAt: new Date(createdAt(60)),
} as const;
// What file 08 writes once his game is measured: a valid case (SEN-07).
const MEASURED = {
  status: 'measured',
  statusReason: null,
  performanceIndex: 14.2,
  baselineSeason: SEASON,
  baselinePhase: 'regular_season',
  baselineGameCount: 12,
  baselineMean: 12.5,
  baselineStandardDeviation: 3.4,
  baselineStatus: 'provisional',
  baselineIsPartial: true,
  normalizedGap: 0.5,
  gapStatus: 'provisional',
} as const;

/** A tracked case of the player waiting for its game, created at `createdAt(index)`. */
function waiting(playerId: string, index: number, overrides: Partial<typeof cases.$inferInsert>) {
  return {
    playerId,
    eventTypeId: MEDIA_STORM,
    origin: 'tracked',
    createdAt: new Date(createdAt(index)),
    status: 'awaiting_game',
    statusReason: 'game_not_played_yet',
    referenceInstantOrigin: 'known_in_advance',
    ...overrides,
  } as const;
}

/** The games of the season that the player played, in order of their start. */
async function playedBy(db: Database, playerId: string) {
  return db
    .select({ id: games.id, tipOff: games.scheduledStartAt })
    .from(boxScores)
    .innerJoin(games, eq(games.id, boxScores.gameId))
    .where(eq(boxScores.playerId, playerId))
    .orderBy(asc(games.scheduledStartAt));
}

/**
 * Two followed players, the first with his lines of the season, and their cases: three
 * waiting tracked ones of the first, by a measured game, by an expected game and with none
 * known; one of the second, of the birthday, whose reference instant meets no game of his,
 * since he has no line; and two of the first that do not wait: a
 * historical one and a tracked one not measurable.
 */
async function world() {
  const created = await createTestDatabase();
  onTestFinished(created.close);
  const { db } = created;
  await insertEventType(db);
  await insertCalendarType(db);
  await insertLeagueSeason(db, SEASON);
  const first = await insertPlayer(db, { source: 'p01' });
  const second = await insertPlayer(db, { source: 'p02' });
  await insertBoxScores(db, { playerId: first.id, source: 'p01', season: SEASON });
  const [opening, next] = await playedBy(db, first.id);
  const referenceInstantAt = new Date((opening?.tipOff.getTime() ?? 0) - MINUTE_MS);
  const caseIds = await db
    .insert(cases)
    .values([
      waiting(first.id, 0, { measuredGameId: next?.id ?? 0 }),
      waiting(first.id, 1, { referenceInstantOrigin: 'known_instant', referenceInstantAt }),
      waiting(first.id, 2, {}),
      waiting(second.id, 3, {
        eventTypeId: BIRTHDAY,
        referenceInstantOrigin: 'known_instant',
        referenceInstantAt,
      }),
      waiting(first.id, 4, { origin: 'historical' }),
      waiting(first.id, 5, { status: 'not_measurable', statusReason: 'no_game_within_window' }),
    ])
    .returning({ id: cases.id });
  return { db, first, second, opening, next, caseIds: caseIds.map(({ id }) => id) };
}

/**
 * Tracked cases of the player from `createdAt(6)` on: one settled without forecast in a season
 * not covered, then, each at one of his games `gameIds` in turn, since a player has one case of
 * a type per game, cases whose game is established by their status or their reason, their
 * forecast settled or not, and one without box score.
 */
async function addLaterCases(db: Database, playerId: string, gameIds: readonly number[]) {
  const atGame = (index: number, game: number, overrides: Partial<typeof cases.$inferInsert>) =>
    waiting(playerId, index, { measuredGameId: gameIds.at(game) ?? 0, ...overrides });
  const later = [
    [waiting(playerId, 6, { status: 'not_measurable', statusReason: 'season_not_covered' }), NONE],
    [atGame(7, 0, MEASURED), {}],
    [atGame(8, 1, { status: 'not_measurable', statusReason: 'box_score_incomplete' }), {}],
    [atGame(9, 2, MEASURED), FROZEN],
    [atGame(10, 3, { status: 'not_measurable', statusReason: 'box_score_suspect' }), NONE],
    [atGame(11, 4, { status: 'not_measurable', statusReason: 'box_score_unavailable' }), {}],
  ] as const;
  for (const [row, forecast] of later) {
    const [{ id } = { id: 0 }] = await db.insert(cases).values(row).returning({ id: cases.id });
    await insertTrackedCase(db, { caseId: id, overrides: forecast });
  }
}

const byCreation = <T extends Readonly<{ createdAt: EpochMs }>>(timings: readonly T[]) =>
  timings.toSorted((left, right) => left.createdAt - right.createdAt);

describe('the timings of the waiting tracked cases', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[CL-SEN-18] [CL-SUI-03] gives each waiting tracked case with the start of its measured game, else of its expected game, else none', async () => {
    const { db, first, second, opening, next } = await world();

    const timings = [
      ...(await trackedCaseTimings(db, { playerId: first.id })),
      ...(await trackedCaseTimings(db, { playerId: second.id })),
    ];

    expect(byCreation(timings)).toStrictEqual([
      {
        playerId: first.id,
        eventTypeId: MEDIA_STORM,
        createdAt: createdAt(0),
        gameStartAt: next?.tipOff.getTime(),
      },
      {
        playerId: first.id,
        eventTypeId: MEDIA_STORM,
        createdAt: createdAt(1),
        gameStartAt: opening?.tipOff.getTime(),
      },
      { playerId: first.id, eventTypeId: MEDIA_STORM, createdAt: createdAt(2), gameStartAt: null },
      { playerId: second.id, eventTypeId: BIRTHDAY, createdAt: createdAt(3), gameStartAt: null },
    ]);
  });

  it('[CL-SEN-18] reads only the cases of the player or of the type it is given', async () => {
    const { db, first, second } = await world();

    const ofFirst = await trackedCaseTimings(db, { playerId: first.id });
    const ofBirthday = await trackedCaseTimings(db, { eventTypeId: BIRTHDAY });

    expect(byCreation(ofFirst).map((timing) => timing.createdAt)).toStrictEqual([
      createdAt(0),
      createdAt(1),
      createdAt(2),
    ]);
    expect(ofBirthday.map(({ playerId }) => playerId)).toStrictEqual([second.id]);
  });

  it('[CL-SEN-18] [SUI-09] [CL-SUI-03] gives the purge the waiting tracked cases and those whose measured game is established while their forecast is not settled, and the replacement the waiting ones alone', async () => {
    const { db, first, opening, next, caseIds } = await world();
    await insertTrackedCase(db, { caseId: caseIds.at(0) ?? 0, overrides: FROZEN });
    await insertTrackedCase(db, { caseId: caseIds.at(5) ?? 0 });
    // His games after the two that the world's cases are at.
    const played = await playedBy(db, first.id);
    const later = played.slice(2);
    await addLaterCases(
      db,
      first.id,
      later.map(({ id }) => id),
    );

    const timings = await holdingTimings(db);

    expect(
      byCreation(timings).map(({ createdAt: at, gameStartAt, isForecastSettled }) => [
        at,
        gameStartAt,
        isForecastSettled,
      ]),
    ).toStrictEqual([
      [createdAt(0), next?.tipOff.getTime(), true],
      [createdAt(1), opening?.tipOff.getTime(), false],
      [createdAt(2), null, false],
      [createdAt(3), null, false],
      [createdAt(7), later[0]?.tipOff.getTime(), false],
      [createdAt(8), later[1]?.tipOff.getTime(), false],
    ]);
    const replaced = await trackedCaseTimings(db, { playerId: first.id });
    expect(byCreation(replaced).map((timing) => timing.createdAt)).toStrictEqual([
      createdAt(0),
      createdAt(1),
      createdAt(2),
    ]);
  });

  it('[SUI-09] [CL-SEN-05] [CL-SUI-03] tells the case whose measured game file 08 has established, a final game he played', () => {
    const states = [
      ['measured', null],
      ['excluded', null],
      ['awaiting_game', 'baseline_building'],
      ['not_measurable', 'insufficient_baseline'],
      ['not_measurable', 'box_score_incomplete'],
      ['not_measurable', 'box_score_suspect'],
      ['awaiting_game', 'statistics_pending'],
      ['awaiting_game', 'game_not_played_yet'],
      ['not_measurable', 'box_score_unavailable'],
      ['not_measurable', 'derived_game_missed'],
      ['not_measurable', 'no_game_within_window'],
    ] as const;

    expect(
      states.map(([status, statusReason]) => isMeasuredGameEstablished({ status, statusReason })),
    ).toStrictEqual([true, true, true, true, true, true, false, false, false, false, false]);
  });

  it('[CL-SEN-18] [CL-SUI-03] counts a case as waiting until its game starts, and for ever while none is known', () => {
    const start = toEpochMs(CREATED + MINUTE_MS);
    const timing = { playerId: 'p', eventTypeId: MEDIA_STORM, createdAt: CREATED };

    expect([
      isWaiting({ ...timing, gameStartAt: start }, toEpochMs(start - 1)),
      isWaiting({ ...timing, gameStartAt: start }, start),
      isWaiting({ ...timing, gameStartAt: null }, toEpochMs(start * 2)),
    ]).toStrictEqual([true, false, true]);
  });
});
