import { asc, eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished } from 'vitest';

import { cases, createTestDatabase, games, profileValueVersions } from '@/lib/db';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertEventType,
  insertLeagueSeason,
  insertPlayer,
  insertProfile,
  insertTrackedCase,
  insertTrend,
  insertValueVersion,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { purgeValueVersions } from './value-version-purge';

import type { Database } from '@/lib/db';
import type { CalculationSubject } from '@/lib/testing';
import type { EpochMs } from '@/lib/time';

// 1 July 2025 at noon UTC: the purge's instant.
const AT = toEpochMs(Date.UTC(2025, 6, 1, 12));
// 1 May 2025 at noon UTC: the creation of the first player's waiting tracked case.
const CREATED = toEpochMs(Date.UTC(2025, 4, 1, 12));
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const SEASON = '2024-25';

/** The instant `minutes` after the creation of the waiting case, before it when negative. */
const minutesFrom = (minutes: number): EpochMs => toEpochMs(CREATED + minutes * MINUTE_MS);

/** The creation `minutes` from that of the first waiting case, as a column holds it. */
const createdAt = (minutes: number) => new Date(minutesFrom(minutes));

// The forecast of a tracked case settled at the start of his game: frozen or late from his
// profile, or none, awaiting a late one (SUI-09, SUI-10, CL-SUI-05).
const CHOSEN = {
  forecastSource: 'player_profile',
  forecastLevel: 'possible',
  forecastDirection: 'increase',
  announcedMeanGap: 0.85,
  forecastCaseCount: 6,
  forecastProfileConfidence: 'medium',
  forecastFrozenAt: createdAt(60),
} as const;
// No forecast chosen yet.
const UNSET = {} as const;
const FROZEN = { ...CHOSEN, forecastState: 'frozen' } as const;
const LATE = { ...CHOSEN, forecastState: 'late' } as const;
const NONE = {
  forecastState: 'none',
  forecastSource: 'none',
  forecastFrozenAt: createdAt(60),
  awaitingLateForecast: true,
} as const;
// A case whose statistics are pending after its game, and one held at an incomplete box score.
const PENDING = { status: 'awaiting_game', statusReason: 'statistics_pending' } as const;
const INCOMPLETE = { status: 'not_measurable', statusReason: 'box_score_incomplete' } as const;
// Cases that left `awaiting_game` without an established game: at a game of unknown
// participation whose box score is unavailable, at a derived game he missed, and with no game
// within the window (CL-SEN-05).
const UNAVAILABLE = { status: 'not_measurable', statusReason: 'box_score_unavailable' } as const;
const MISSED = { status: 'not_measurable', statusReason: 'derived_game_missed' } as const;
const NO_GAME = {
  status: 'not_measurable',
  statusReason: 'no_game_within_window',
  measuredGameId: null,
} as const;

/**
 * A database of the test's own with two followed players and the historical-only profile of
 * each of them for the media storm, and the media storm's trend.
 */
async function world() {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const created = await createTestDatabase();
  onTestFinished(created.close);
  const { db } = created;
  await insertEventType(db);
  await insertCalendarType(db);
  await insertLeagueSeason(db, SEASON);
  const first = await insertPlayer(db, { source: 'p01' });
  const second = await insertPlayer(db, { source: 'p02' });
  const view = 'historical_only';
  const ofFirst = await insertProfile(db, { playerId: first.id, eventTypeId: MEDIA_STORM, view });
  const ofSecond = await insertProfile(db, { playerId: second.id, eventTypeId: MEDIA_STORM, view });
  const trend = await insertTrend(db, { eventTypeId: MEDIA_STORM, view });
  return { db, first, ofFirst, ofSecond, trend };
}

/** Writes versions of `subject` effective at each of `minutes` from the creation, giving their ids. */
async function versions(db: Database, subject: CalculationSubject, minutes: readonly number[]) {
  const ids: number[] = [];
  for (const minute of minutes) {
    const version = await insertValueVersion(db, { subject, effectiveAt: minutesFrom(minute) });
    ids.push(version.id);
  }
  return ids;
}

/**
 * Writes a tracked case of the player waiting for its game, of the media storm unless `columns`
 * names another, and gives its identifier.
 */
async function waiting(
  db: Database,
  columns: Partial<typeof cases.$inferInsert> & Readonly<{ playerId: string; createdAt: Date }>,
) {
  const [row] = await db
    .insert(cases)
    .values({
      eventTypeId: MEDIA_STORM,
      origin: 'tracked',
      status: 'awaiting_game',
      statusReason: 'game_not_played_yet',
      referenceInstantOrigin: 'known_in_advance',
      ...columns,
    })
    .returning({ id: cases.id });
  return row?.id ?? 0;
}

/** The season's first game, which started before the purge, moved to start at `startAt` when given. */
async function gameOf(db: Database, startAt?: EpochMs) {
  const [first] = await db
    .select({ id: games.id })
    .from(games)
    .orderBy(asc(games.scheduledStartAt));
  const id = first?.id ?? 0;
  if (startAt !== undefined) {
    await db
      .update(games)
      .set({ scheduledStartAt: new Date(startAt) })
      .where(eq(games.id, id));
  }
  return id;
}

const purge = async (db: Database) => db.transaction(async (tx) => purgeValueVersions(tx, AT));

const left = async (db: Database) => {
  const rows = await db
    .select({ id: profileValueVersions.id })
    .from(profileValueVersions)
    .orderBy(asc(profileValueVersions.id));
  return rows.map(({ id }) => id);
};

describe('the purge of the value versions', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[CL-SEN-18] [CL-SUI-03] keeps, for a pair and a type that a tracked case waits on, the version in force at its creation and those after', async () => {
    const { db, first, ofFirst, ofSecond, trend } = await world();
    const ofPair = await versions(db, { profileId: ofFirst.id }, [-2, -1, 0, 1]);
    // The other player's pair keeps its latest alone: the first player's cases hold none of it.
    const ofOtherPair = await versions(db, { profileId: ofSecond.id }, [-1, 1]);
    const ofTrend = await versions(db, { trendId: trend.id }, [-1, 1]);
    // A later case of the pair, read first, leaves the cutoff at the earliest one's creation.
    await waiting(db, { playerId: first.id, createdAt: createdAt(5) });
    await waiting(db, { playerId: first.id, createdAt: createdAt(0) });
    // An earlier case of another type holds nothing of the media storm.
    await waiting(db, { playerId: first.id, createdAt: createdAt(-10), eventTypeId: BIRTHDAY });

    await expect(purge(db)).resolves.toBe(3);

    const kept = [...ofPair.slice(2), ...ofOtherPair.slice(1), ...ofTrend];
    await expect(left(db)).resolves.toStrictEqual(kept);
  });

  it('[CL-SEN-18] keeps, of two versions in force from one instant, the later recorded, by id', async () => {
    const { db, first, ofFirst } = await world();
    const [, retimed = 0, atCreation] = await versions(db, { profileId: ofFirst.id }, [-1, 5, 0]);
    // Moved back to the creation, its row comes after the next one in the order it is stored.
    await db
      .update(profileValueVersions)
      .set({ effectiveAt: createdAt(0) })
      .where(eq(profileValueVersions.id, retimed));
    await waiting(db, { playerId: first.id, createdAt: createdAt(0) });

    await expect(purge(db)).resolves.toBe(2);

    await expect(left(db)).resolves.toStrictEqual([atCreation]);
  });

  it('[CL-SEN-18] keeps every version when none was in force at the creation of the waiting case', async () => {
    const { db, first, ofFirst } = await world();
    const ids = await versions(db, { profileId: ofFirst.id }, [1, 2]);
    await waiting(db, { playerId: first.id, createdAt: createdAt(0) });

    await expect(purge(db)).resolves.toBe(0);

    await expect(left(db)).resolves.toStrictEqual(ids);
  });

  it.each([
    [
      'awaiting its statistics, its forecast not settled',
      { state: PENDING, forecast: UNSET, deleted: 2 },
    ],
    [
      'held at an incomplete box score, its forecast not settled',
      { state: INCOMPLETE, forecast: UNSET, deleted: 2 },
    ],
    ['whose forecast is frozen', { state: INCOMPLETE, forecast: FROZEN, deleted: 3 }],
    ['whose forecast is late', { state: INCOMPLETE, forecast: LATE, deleted: 3 }],
    ['without forecast, awaiting a late one', { state: INCOMPLETE, forecast: NONE, deleted: 3 }],
    [
      'without box score, its forecast not settled',
      { state: UNAVAILABLE, forecast: UNSET, deleted: 3 },
    ],
    [
      'having missed its derived game, its forecast not settled',
      { state: MISSED, forecast: UNSET, deleted: 3 },
    ],
    [
      'with no game within the window, its forecast not settled',
      { state: NO_GAME, forecast: UNSET, deleted: 3 },
    ],
  ] as const)(
    '[CL-SEN-18] [SUI-09] [CL-SUI-03] keeps, once the game of a tracked case has started or when it has none, the versions it needs only while it awaits its game or has it established, until its forecast is settled: a case %s',
    async (_case, { state, forecast, deleted }) => {
      const { db, first, ofFirst, trend } = await world();
      const ofPair = await versions(db, { profileId: ofFirst.id }, [-2, -1, 0, 1]);
      const ofTrend = await versions(db, { trendId: trend.id }, [-2, -1, 0, 1]);
      const measuredGameId = await gameOf(db);
      const caseId = await waiting(db, {
        playerId: first.id,
        createdAt: createdAt(0),
        measuredGameId,
        ...state,
      });
      await insertTrackedCase(db, { caseId, overrides: forecast });
      // A historical case of the pair, created before, needs nothing.
      await waiting(db, { playerId: first.id, createdAt: createdAt(-5), origin: 'historical' });

      // As many of the pair's versions go as of the type's trend's.
      await expect(purge(db)).resolves.toBe(2 * deleted);

      const kept = [...ofPair.slice(deleted), ...ofTrend.slice(deleted)];
      await expect(left(db)).resolves.toStrictEqual(kept);
    },
  );

  it('[CL-SEN-18] [CL-SUI-03] keeps the versions of a tracked case whose game has not started, whatever its forecast', async () => {
    const { db, first, ofFirst } = await world();
    const ids = await versions(db, { profileId: ofFirst.id }, [-2, -1, 0, 1]);
    // A decision moved the measured game of a frozen case to a game the day after the purge.
    const measuredGameId = await gameOf(db, toEpochMs(AT + DAY_MS));
    const caseId = await waiting(db, {
      playerId: first.id,
      createdAt: createdAt(0),
      measuredGameId,
    });
    await insertTrackedCase(db, { caseId, overrides: FROZEN });

    await expect(purge(db)).resolves.toBe(2);

    await expect(left(db)).resolves.toStrictEqual(ids.slice(2));
  });
});
