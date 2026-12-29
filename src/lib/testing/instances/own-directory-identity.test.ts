import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, expectTypeOf, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  fetchQueueItems,
  followedPlayers,
  playerDirectoryEntries,
  playerDirectoryTeams,
  seasons,
  statsSourceMappings,
  statsSourceVersions,
} from '@/lib/db';
import {
  confirmMapping,
  fetchProgress,
  namesToSearch,
  requestHistory,
  searchCandidates,
} from '@/lib/games';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { insertUnmappedPlayer } from '../factories/players';
import { DATABASE_TEST_TIMEOUT_MS } from '../timeouts';
import { ownDirectoryIdentity } from './own-directory-identity';

import type { JsonValue } from '../instance-scenario';
import type { OwnDirectoryIdentity } from './own-directory-identity';
import type { Database } from '@/lib/db';
import type { StatsSourceAccess } from '@/lib/stats-source';

// Every call to the statistics source goes to the shared fake, as on the hermetic server: its
// first covered season is 2024-25.
vi.mock(import('@/lib/stats-source'), async (importOriginal) => {
  const original = await importOriginal();
  const access = (): StatsSourceAccess => ({ ok: true, source: original.fakeStatsSource() });
  return { ...original, statsSource: vi.fn(access) };
});

const IN_NOVEMBER = toEpochMs(Date.UTC(2026, 10, 20, 8));
const IN_JANUARY = toEpochMs(Date.UTC(2027, 0, 15, 8));
// Still 31 December 2026 in the US, already 2027 in UTC.
const NEW_YEAR_IN_UTC = toEpochMs(Date.UTC(2027, 0, 1, 3));
const EARLIER = new Date(Date.UTC(2026, 9, 1, 8));
// The keys of two instances, as two tests would have them.
const A = '188785e9f1';
const B = 'd97933a0b4';
const NAME_A = 'Merrit Eskdale 188785e9f1';
const AN_ID: unknown = expect.any(Number);

/** The files recorded as read, by season then file, with their versions. */
const versionsOf = async (db: Database) =>
  db
    .select({
      season: statsSourceVersions.season,
      resource: statsSourceVersions.resource,
      version: statsSourceVersions.version,
    })
    .from(statsSourceVersions)
    .orderBy(asc(statsSourceVersions.season), asc(statsSourceVersions.resource));

/** The two files of each of `read`, recorded with no version. */
const filesOf = (read: readonly string[]) =>
  read.flatMap((season) =>
    ['season_games', 'season_players'].map((resource) => ({ season, resource, version: null })),
  );

describe('ownDirectoryIdentity', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let clock: ReturnType<typeof fixedClock>;

  beforeEach(async () => {
    clock = fixedClock(IN_NOVEMBER);
    onTestFinished(installFakeClock(clock));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TRV-76] writes one identity of 2023-24 under the names of its key, and answers it with its team', async () => {
    const written = await ownDirectoryIdentity.write(db, A);

    expectTypeOf<OwnDirectoryIdentity>().toExtend<JsonValue>();
    expect(written).toStrictEqual({
      identity: {
        sourcePlayerRef: 'own-directory-identity-188785e9f1',
        name: NAME_A,
        season: '2023-24',
      },
      team: { id: AN_ID, name: 'Granite Falls Bison' },
    });
    await expect(db.select().from(playerDirectoryEntries)).resolves.toStrictEqual([
      {
        id: AN_ID,
        statsSource: 'sportsdataverse_espn',
        season: '2023-24',
        sourcePlayerRef: 'own-directory-identity-188785e9f1',
        displayName: NAME_A,
        searchNames: ['merrit eskdale 188785e9f1'],
        fetchedAt: new Date(IN_NOVEMBER),
      },
    ]);
    await expect(db.select().from(playerDirectoryTeams)).resolves.toStrictEqual([
      {
        entryId: AN_ID,
        teamId: written.team.id,
        firstGameOn: '2023-10-24',
        lastGameOn: '2024-04-07',
      },
    ]);
    await expect(
      db.select().from(seasons).where(eq(seasons.season, '2023-24')),
    ).resolves.toStrictEqual([
      {
        season: '2023-24',
        statsSource: 'sportsdataverse_espn',
        phasesWithLines: [],
        gamesWithoutLines: 0,
        coverageFetchedAt: null,
      },
    ]);
  });

  it.each([
    ['in November 2026', IN_NOVEMBER, ['2024-25', '2025-26']],
    ['on the US evening of 31 December 2026', NEW_YEAR_IN_UTC, ['2024-25', '2025-26']],
    ['in January 2027', IN_JANUARY, ['2024-25', '2025-26', '2026-27']],
  ])(
    '[TRV-76] [CL-STA-29] finishes the read of the installation %s, with no row for the season that starts in the calendar year',
    async (_when, at, read) => {
      clock.advance(at - IN_NOVEMBER);
      await expect(fetchProgress(db)).resolves.toMatchObject({
        ok: true,
        value: { seasonsRead: 0, isFinished: false },
      });

      await ownDirectoryIdentity.write(db, A);

      await expect(versionsOf(db)).resolves.toStrictEqual(filesOf(read));
      await expect(fetchProgress(db)).resolves.toStrictEqual({
        ok: true,
        value: {
          seasonsRead: read.length,
          seasonsTotal: read.length,
          isFinished: true,
          estimatedEndAt: null,
        },
      });
    },
  );

  it('[TRV-76] leaves a season and a file that a read stored already as they are', async () => {
    const statsSource = 'sportsdataverse_espn';
    await db.insert(seasons).values({
      season: '2023-24',
      statsSource,
      phasesWithLines: ['regular_season'],
      gamesWithoutLines: 3,
      coverageFetchedAt: EARLIER,
    });
    await db.insert(statsSourceVersions).values({
      statsSource,
      resource: 'season_games',
      season: '2024-25',
      version: 'v7',
      fetchedAt: EARLIER,
    });
    const seasonBefore = await db.select().from(seasons);
    const versionBefore = await db.select().from(statsSourceVersions);

    await ownDirectoryIdentity.write(db, A);

    await expect(
      db.select().from(seasons).where(eq(seasons.season, '2023-24')),
    ).resolves.toStrictEqual(seasonBefore);
    await expect(
      db.select().from(statsSourceVersions).where(eq(statsSourceVersions.version, 'v7')),
    ).resolves.toStrictEqual(versionBefore);
    await expect(versionsOf(db)).resolves.toHaveLength(4);
  });

  it('[TRV-76] [JOU-10] writes two instances side by side, each found alone by its name, over the shared rows written once', async () => {
    const mine = await ownDirectoryIdentity.write(db, A);
    await ownDirectoryIdentity.write(db, B);

    await expect(searchCandidates(db, [mine.identity.name])).resolves.toMatchObject([
      {
        sourcePlayerRef: 'own-directory-identity-188785e9f1',
        displayName: NAME_A,
        teamIds: [mine.team.id],
        firstSeason: '2023-24',
        lastSeason: '2023-24',
        followedAs: null,
      },
    ]);
    await expect(db.select().from(playerDirectoryEntries)).resolves.toHaveLength(2);
    await expect(
      db.select({ season: seasons.season }).from(seasons).orderBy(asc(seasons.season)),
    ).resolves.toStrictEqual([{ season: '2023-24' }, { season: '2024-25' }]);
    await expect(versionsOf(db)).resolves.toStrictEqual(filesOf(['2024-25', '2025-26']));
  });

  it('[CL-STA-32] is found alone by the names to search of a player with a one-word variant, which every instance answers', async () => {
    const { identity } = await ownDirectoryIdentity.write(db, A);
    await ownDirectoryIdentity.write(db, B);
    const refsFor = async (names: readonly string[]) => {
      const found = await searchCandidates(db, names);
      return found.map(({ sourcePlayerRef }) => sourcePlayerRef);
    };

    await expect(refsFor(['Merrit'])).resolves.toHaveLength(2);
    await expect(refsFor(namesToSearch(identity.name, ['Merrit']))).resolves.toStrictEqual([
      identity.sourcePlayerRef,
    ]);
  });

  it('says whether the instance of a key exists: after its write, and only for its key', async () => {
    await expect(ownDirectoryIdentity.exists(db, A)).resolves.toBe(false);

    await ownDirectoryIdentity.write(db, A);

    await expect(ownDirectoryIdentity.exists(db, A)).resolves.toBe(true);
    await expect(ownDirectoryIdentity.exists(db, B)).resolves.toBe(false);
  });

  it('[TRV-76] follows nobody, and leaves nothing to fetch once a journey confirms the identity for its player', async () => {
    const { identity } = await ownDirectoryIdentity.write(db, A);
    await expect(db.select().from(followedPlayers)).resolves.toStrictEqual([]);
    await expect(db.select().from(statsSourceMappings)).resolves.toStrictEqual([]);
    const player = await insertUnmappedPlayer(db, { displayName: identity.name });

    await expect(
      db.transaction(async (tx) =>
        confirmMapping(tx, {
          playerId: player.id,
          sourcePlayerRef: identity.sourcePlayerRef,
        }),
      ),
    ).resolves.toStrictEqual({ ok: true, value: { formerLinesDeleted: 0 } });

    await expect(
      requestHistory(db, { playerId: player.id, pendingCaseDays: [] }),
    ).resolves.toStrictEqual({ ok: true, value: [] });
    await expect(db.select().from(fetchQueueItems)).resolves.toStrictEqual([]);
  });
});
