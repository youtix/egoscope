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
const SEASON = '2024-25';

/** The instant `minutes` after the creation of the waiting case, before it when negative. */
const minutesFrom = (minutes: number): EpochMs => toEpochMs(CREATED + minutes * MINUTE_MS);

/** The creation `minutes` from that of the first waiting case, as a column holds it. */
const createdAt = (minutes: number) => new Date(minutesFrom(minutes));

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

/** Writes a tracked case of the player waiting for its game, of the media storm unless `columns` names another. */
async function waiting(
  db: Database,
  columns: Partial<typeof cases.$inferInsert> & Readonly<{ playerId: string; createdAt: Date }>,
) {
  await db.insert(cases).values({
    eventTypeId: MEDIA_STORM,
    origin: 'tracked',
    status: 'awaiting_game',
    statusReason: 'game_not_played_yet',
    referenceInstantOrigin: 'known_in_advance',
    ...columns,
  });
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

  it('[CL-SEN-18] [CL-SUI-03] keeps only the latest version once the game of the tracked case has started, or of a case that does not wait', async () => {
    const { db, first, ofFirst } = await world();
    const ids = await versions(db, { profileId: ofFirst.id }, [-1, 0, 1]);
    const [started] = await db
      .select({ id: games.id })
      .from(games)
      .orderBy(asc(games.scheduledStartAt));
    const before = { playerId: first.id, createdAt: createdAt(-5) };
    await waiting(db, { ...before, measuredGameId: started?.id ?? 0 });
    await waiting(db, { ...before, origin: 'historical' });

    await expect(purge(db)).resolves.toBe(2);

    await expect(left(db)).resolves.toStrictEqual(ids.slice(2));
  });
});
