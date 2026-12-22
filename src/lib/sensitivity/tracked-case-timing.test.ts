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

import { holdingTimings, isWaiting, trackedCaseTimings } from './tracked-case-timing';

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

  it('[CL-SEN-18] [SUI-09] gives the purge the waiting tracked cases and those of any status whose forecast is not settled, and the replacement the waiting ones alone', async () => {
    const { db, first, opening, next, caseIds } = await world();
    const measured = caseIds.at(0) ?? 0;
    const notMeasurable = caseIds.at(5) ?? 0;
    await insertTrackedCase(db, { caseId: measured, overrides: FROZEN });
    await insertTrackedCase(db, { caseId: notMeasurable });
    const [settled] = await db
      .insert(cases)
      .values(
        waiting(first.id, 6, { status: 'not_measurable', statusReason: 'season_not_covered' }),
      )
      .returning({ id: cases.id });
    await insertTrackedCase(db, { caseId: settled?.id ?? 0, overrides: NONE });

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
      [createdAt(5), null, false],
    ]);
    const replaced = await trackedCaseTimings(db, { playerId: first.id });
    expect(byCreation(replaced).map((timing) => timing.createdAt)).toStrictEqual([
      createdAt(0),
      createdAt(1),
      createdAt(2),
    ]);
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
