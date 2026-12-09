import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { coverage, plannedEnds } from '@/lib/backtests';
import { createTestDatabase } from '@/lib/db';
import { get as getPlayer } from '@/lib/players';
import {
  BIRTHDAY,
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertProfile,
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
    expect(coverage).toHaveBeenCalledExactlyOnceWith(db, playerId);
    expect(plannedEnds).toHaveBeenCalledExactlyOnceWith(db, playerId);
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

  it('[CL-IHM-19] names no profile for a player identifier that is no uuid, an unknown player, an unknown type, or a pair without a profile', async () => {
    const { db, playerId } = await profiledDatabase();
    // A validated calendar-derived type of which the player has no profile.
    await insertCalendarType(db);

    expect(await profileScreen(db, 'not-a-uuid', MEDIA_STORM)).toBeNull();
    // A malformed identifier names no player, and the screen reads nothing for it.
    expect(getPlayer).not.toHaveBeenCalled();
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
