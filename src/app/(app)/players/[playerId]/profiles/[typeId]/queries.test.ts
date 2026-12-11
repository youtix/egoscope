import { eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { coverage, plannedEnds } from '@/lib/backtests';
import { createTestDatabase, eventTypes, followedPlayers, importEventOutcomes } from '@/lib/db';
import { listRegistry, setParam } from '@/lib/params';
import { get as getPlayer } from '@/lib/players';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertImport,
  insertProfile,
  insertRequest,
  MEDIA_STORM,
  profiledPlayer,
} from '@/lib/testing';
import { toEpochMs, toIsoDate } from '@/lib/time';

import { profileScreen, profileZoneStatement } from './queries';

import type { TypeCoverageEntry } from '@/lib/backtests';
import type { Database } from '@/lib/db';

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));
// The coverage reads run as they are, unless a test gives their answer.
vi.mock(import('@/lib/backtests'), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    coverage: vi.fn(actual.coverage),
    plannedEnds: vi.fn(actual.plannedEnds),
  };
});

// The read of the player runs as it is, so that a test sees whether it ran.
vi.mock(import('@/lib/players'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, get: vi.fn(actual.get) };
});

// A uuid that names no player.
const UNKNOWN_PLAYER = '0b6f3c1e-2d4a-4e5f-9a8b-7c6d5e4f3a2b';
// The import that covered a type, Wednesday 18 November 2026.
const IMPORTED_AT = toEpochMs(Date.UTC(2026, 10, 18, 23, 30));
// The owner's case number below which proportions are counts, other than the default 20.
const COUNTS_BELOW_CASES = 8;
// The lot of the parameters listed, and the version of a parameter never set.
const LOT = 1;
const NO_VERSION = 0;

/** A database of its own with the profiled player and his media-storm profile, which the test closes. */
async function profiledDatabase(): Promise<
  Readonly<{ db: Database; playerId: string; name: string }>
> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  const { player } = await profiledPlayer(database.db);
  await insertProfile(database.db, { playerId: player.id });
  return { db: database.db, playerId: player.id, name: player.displayName };
}

/**
 * Saves `value` as the owner's case number below which proportions are counts, from the
 * version in force, as the parameters screen saves it (TRV-35).
 */
async function setCountsBelowCases(db: Database, value: number): Promise<void> {
  const saved = await db.transaction(async (tx) => {
    const rows = await listRegistry(tx, LOT);
    const row = rows.find(({ key }) => key === 'sensitivity.countsBelowCases');
    return setParam(tx, {
      key: 'sensitivity.countsBelowCases',
      value,
      expectedVersion: row?.setting?.version ?? NO_VERSION,
    });
  });
  expect(saved.ok).toBe(true);
}

/** Imports a result for a new request of the player, which refuses `refusals` of its events. */
async function importWithRefusals(db: Database, playerId: string, refusals: number): Promise<void> {
  const request = await insertRequest(db, { playerId });
  const { id: importId } = await insertImport(db, { request });
  if (refusals > 0) {
    await db.insert(importEventOutcomes).values(
      Array.from({ length: refusals }, (_, index) => ({
        importId,
        outcome: 'refused' as const,
        position: index + 1,
        reason: 'type_missing' as const,
      })),
    );
  }
}

/** A player's coverage of a type, covered from 2019-10-23 to the end of 2024-25, then not. */
function coveredOf(eventTypeId: string, isIncluded = true): TypeCoverageEntry {
  return {
    eventTypeId,
    name: eventTypeId,
    coveredPeriods: [
      {
        startOn: toIsoDate('2019-10-23'),
        endOn: toIsoDate('2025-06-30'),
        sheetVersionNumber: 1,
        origin: 'import',
        importId: 1,
        recordedAt: IMPORTED_AT,
      },
    ],
    isIncluded,
    isCoveredUnderEarlierVersion: false,
    firstUncoveredOn: toIsoDate('2025-07-01'),
  };
}

describe('profileScreen', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[IHM-24] [SEN-46] [CL-SEN-22] gives the profile of the pair with the names of the player and of the type, his coverage warning, his remaining refusals and the case number below which proportions are counts', async () => {
    const { db, playerId, name } = await profiledDatabase();

    const screen = await profileScreen(db, playerId, MEDIA_STORM);

    expect(screen).toMatchObject({
      playerName: name,
      typeName: 'Media storm',
      coverageWarning: null,
      remainingRefusals: 0,
      countsBelowCases: 20,
    });
    expect(screen?.profile).toMatchObject({ playerId, eventTypeId: MEDIA_STORM });
    expect(screen?.profile.values.tally.validCount).toBe(7);
    // The calls hold the database, which a failed assertion would write out whole: compare
    // the identifiers alone.
    expect(
      [coverage, plannedEnds].map((read) =>
        vi.mocked(read).mock.calls.map(([database, id]) => [database === db, id]),
      ),
    ).toStrictEqual([[[true, playerId]], [[true, playerId]]]);
  });

  it('[SEN-39] [CL-SEN-21] gives the case number below which proportions are counts that the owner set', async () => {
    const { db, playerId } = await profiledDatabase();
    await setCountsBelowCases(db, COUNTS_BELOW_CASES);

    const screen = await profileScreen(db, playerId, MEDIA_STORM);

    expect(screen?.countsBelowCases).toBe(COUNTS_BELOW_CASES);
  });

  it("[SEN-46] [CL-SEN-22] adds up the remaining refusals of every request of the player, an earlier one's included when a later import refused nothing", async () => {
    const { db, playerId } = await profiledDatabase();
    await importWithRefusals(db, playerId, 2);
    await importWithRefusals(db, playerId, 0);

    const screen = await profileScreen(db, playerId, MEDIA_STORM);

    expect(screen?.remainingRefusals).toBe(2);
  });

  it("[SEN-46] [BKT-06] warns of the coverage of the profile's own type, up to the last day that the imports planned for it", async () => {
    const { db, playerId } = await profiledDatabase();
    // The answer stopped at the end of 2024-25 while the request planned the media storm to
    // 11 November 2026; another type is not covered and was planned to an earlier day.
    vi.mocked(coverage).mockResolvedValue([
      coveredOf('trade-rumor', false),
      coveredOf(MEDIA_STORM),
    ]);
    vi.mocked(plannedEnds).mockResolvedValue(
      new Map([
        ['trade-rumor', '2025-06-30'],
        [MEDIA_STORM, '2026-11-11'],
      ]),
    );

    const screen = await profileScreen(db, playerId, MEDIA_STORM);

    expect(screen?.coverageWarning).toBe('incomplete_profile');
  });

  it('[SEN-36] [CL-IHM-19] opens the archived profile of a withdrawn type and a withdrawn player, with their names', async () => {
    const { db, playerId, name } = await profiledDatabase();
    await db
      .update(eventTypes)
      .set({
        status: 'withdrawn',
        withdrawalReasonKind: 'entered',
        withdrawalReason: 'Not followed any more.',
      })
      .where(eq(eventTypes.id, MEDIA_STORM));
    await db
      .update(followedPlayers)
      .set({ status: 'withdrawn' })
      .where(eq(followedPlayers.id, playerId));

    const screen = await profileScreen(db, playerId, MEDIA_STORM);

    expect(screen).toMatchObject({ playerName: name, typeName: 'Media storm' });
    expect(screen?.profile.notices).toStrictEqual(['archived']);
  });

  it('[CL-IHM-19] names no profile for a player identifier that is no uuid, an unknown player, an unknown type, or a pair without a profile', async () => {
    const { db, playerId } = await profiledDatabase();
    // A validated calendar-derived type of which the player has no profile.
    await insertCalendarType(db);

    expect(await profileScreen(db, 'not-a-uuid', MEDIA_STORM)).toBeNull();
    // A malformed identifier names no player, and the screen reads nothing for it. A call
    // holds the database, which a failed assertion would write out whole: compare the
    // identifiers alone.
    expect(vi.mocked(getPlayer).mock.calls.map(([, id]) => id)).toStrictEqual([]);
    const refused = [
      await profileScreen(db, UNKNOWN_PLAYER, MEDIA_STORM),
      await profileScreen(db, playerId, 'no-such-type'),
      await profileScreen(db, playerId, BIRTHDAY),
    ];
    expect(refused).toStrictEqual([null, null, null]);
  });
});

describe('profileZoneStatement', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it("[CL-IHM-04] states the owner's zone, in which the profile detail writes its dates", async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    getDb.mockResolvedValue({ ok: true, db: database.db });

    await expect(profileZoneStatement()).resolves.toBe('Times in Paris time');
  });

  it('fails the screen, for the error screen to show, on a server without a database', async () => {
    getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(profileZoneStatement()).rejects.toThrow(
      'The profile detail cannot reach the database: database-not-configured.',
    );
  });
});
