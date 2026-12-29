import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  getDb,
  mappingCandidates,
  playerDirectoryEntries,
  playerDirectoryTeams,
  seasons,
  statsSourceMappings,
} from '@/lib/db';
import { confirmMapping, markMappingToEstablish, pendingMappings, teams } from '@/lib/games';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertLeagueSeason,
  insertPlayer,
  insertUnmappedPlayer,
} from '@/lib/testing';

import { playerMapping } from './mapping-queries';

import type { Database } from '@/lib/db';
import type { TeamName } from '@/lib/games';

// The database that the section reads: each test's own.
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: vi.fn(),
}));

const STATS_SOURCE = 'sportsdataverse_espn';
const LATEST = '2026-27';
const NAME = 'Merrit Eskdale';
const UNKNOWN_PLAYER = '0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9fff';

/** One season of an identity: its name that season, and its teams with the day of its last game for each. */
type SeasonLine = Readonly<{
  ref: string;
  season: string;
  name?: string;
  teams: readonly Readonly<{ teamId: number; lastGameOn: string }>[];
}>;

/** Writes the seasons of an identity in the stored directory. */
async function writeDirectory(db: Database, lines: readonly SeasonLine[]): Promise<void> {
  for (const { ref, season, name = NAME, teams: teamsOfSeason } of lines) {
    await db.insert(seasons).values({ season, statsSource: STATS_SOURCE }).onConflictDoNothing();
    const entries = await db
      .insert(playerDirectoryEntries)
      .values({
        statsSource: STATS_SOURCE,
        season,
        sourcePlayerRef: ref,
        displayName: name,
        searchNames: [name.toLowerCase()],
        fetchedAt: new Date(Date.UTC(2026, 10, 1)),
      })
      .returning({ entryId: playerDirectoryEntries.id });
    const rows = entries.flatMap(({ entryId }) =>
      teamsOfSeason.map((team) => ({ entryId, firstGameOn: '2020-10-20', ...team })),
    );
    if (rows.length > 0) {
      await db.insert(playerDirectoryTeams).values(rows);
    }
  }
}

/** The identifier of the one team of `location`. */
function teamIdOf(current: readonly TeamName[], location: string): number {
  const team = current.find((candidate) => candidate.location === location);
  if (team === undefined) {
    throw new Error(`Expected a team of ${location}.`);
  }
  return team.teamId;
}

/** Establishes the mapping of the player to `sourcePlayerRef`, as a confirmation does. */
async function confirm(db: Database, playerId: string, sourcePlayerRef: string): Promise<void> {
  const confirmed = await db.transaction(async (tx) =>
    confirmMapping(tx, { playerId, sourcePlayerRef }),
  );
  expect(confirmed.ok).toBe(true);
}

describe('playerMapping', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  // Three current teams of the league.
  let first: number;
  let second: number;
  let third: number;
  let teamNames: ReadonlyMap<number, string>;

  beforeEach(async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
    vi.mocked(getDb).mockResolvedValue({ ok: true, db });
    await insertLeagueSeason(db, LATEST);
    const current = await teams(db);
    first = teamIdOf(current, 'Granite Falls');
    second = teamIdOf(current, 'Harbor City');
    third = teamIdOf(current, 'Pine Valley');
    teamNames = new Map(
      current.map(({ teamId, location, name }) => [teamId, `${location} ${name}`]),
    );
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[JOU-12] gives the identity in force: the name of its latest season, its teams from the latest, each once, and its seasons', async () => {
    const player = await insertUnmappedPlayer(db, { displayName: NAME });
    await writeDirectory(db, [
      {
        ref: 'x1',
        season: '2024-25',
        name: 'M. Eskdale',
        teams: [{ teamId: first, lastGameOn: '2025-04-01' }],
      },
      {
        ref: 'x1',
        season: LATEST,
        teams: [
          { teamId: second, lastGameOn: '2026-10-30' },
          { teamId: third, lastGameOn: '2026-11-20' },
        ],
      },
      {
        ref: 'x1',
        season: '2025-26',
        name: 'M. Eskdale',
        teams: [{ teamId: first, lastGameOn: '2026-04-01' }],
      },
      { ref: 'x2', season: LATEST, teams: [{ teamId: first, lastGameOn: '2026-11-25' }] },
    ]);
    await confirm(db, player.id, 'x1');

    await expect(playerMapping(player.id)).resolves.toStrictEqual({
      status: 'established',
      identity: {
        sourcePlayerRef: 'x1',
        displayName: NAME,
        currentTeamId: third,
        teamIds: [third, second, first],
        firstSeason: '2024-25',
        lastSeason: LATEST,
        followedAs: null,
      },
      teamNames,
    });
  });

  it('[JOU-12] gives no current team to an identity that the latest season does not list, nor any team to one without a team line', async () => {
    const [former, teamless] = [
      await insertUnmappedPlayer(db, { displayName: 'Former Player' }),
      await insertUnmappedPlayer(db, { displayName: 'Teamless Player' }),
    ];
    await writeDirectory(db, [
      { ref: 'x1', season: '2024-25', teams: [{ teamId: first, lastGameOn: '2025-04-01' }] },
      { ref: 'x2', season: LATEST, teams: [] },
    ]);
    await confirm(db, former.id, 'x1');
    await confirm(db, teamless.id, 'x2');

    await expect(playerMapping(former.id)).resolves.toMatchObject({
      identity: { currentTeamId: null, teamIds: [first], lastSeason: '2024-25' },
    });
    await expect(playerMapping(teamless.id)).resolves.toMatchObject({
      identity: { sourcePlayerRef: 'x2', displayName: NAME, currentTeamId: null, teamIds: [] },
    });
  });

  it('[JOU-12] says that the mapping is established when the stored directory does not list its identity', async () => {
    const player = await insertPlayer(db, { source: 'p01' });

    await expect(playerMapping(player.id)).resolves.toStrictEqual({
      status: 'established',
      identity: null,
      teamNames,
    });
  });

  it('[JOU-10] [CL-JOU-04] [CL-TRV-14] gives the stored candidates in the order of the search, with the preselected one and the followed player of a linked one', async () => {
    const other = await insertUnmappedPlayer(db, { displayName: 'Corin Ashdown' });
    const player = await insertUnmappedPlayer(db, { displayName: NAME });
    await writeDirectory(db, [
      { ref: 'x1', season: '2024-25', teams: [{ teamId: first, lastGameOn: '2025-04-01' }] },
      { ref: 'x2', season: LATEST, teams: [{ teamId: second, lastGameOn: '2026-11-20' }] },
    ]);
    await confirm(db, other.id, 'x2');
    const pending = await pendingMappings(db);
    // The mark that a replacement source's crosswalk leaves on a candidate.
    await db.insert(mappingCandidates).values(
      pending.map(({ mappingId }) => ({
        mappingId,
        sourcePlayerRef: 'x1',
        displayName: NAME,
        isPreselected: true,
      })),
    );
    await db.transaction(async (tx) => markMappingToEstablish(tx, { playerId: player.id }));

    await expect(playerMapping(player.id)).resolves.toStrictEqual({
      status: 'to_establish',
      candidates: [
        {
          sourcePlayerRef: 'x2',
          displayName: NAME,
          currentTeamId: second,
          teamIds: [second],
          firstSeason: LATEST,
          lastSeason: LATEST,
          isPreselected: false,
          followedAs: { playerId: other.id, displayName: 'Corin Ashdown' },
        },
        {
          sourcePlayerRef: 'x1',
          displayName: NAME,
          currentTeamId: null,
          teamIds: [first],
          firstSeason: '2024-25',
          lastSeason: '2024-25',
          isPreselected: true,
          followedAs: null,
        },
      ],
      teamNames,
    });
  });

  it('[JOU-10] never gives the mapping of another player', async () => {
    const searched = await insertUnmappedPlayer(db, { displayName: NAME });
    const without = await insertUnmappedPlayer(db, { displayName: 'Corin Ashdown' });
    const mapped = await insertUnmappedPlayer(db, { displayName: 'Oswin Tarrant' });
    await writeDirectory(db, [
      { ref: 'x1', season: LATEST, teams: [{ teamId: first, lastGameOn: '2026-11-20' }] },
      {
        ref: 'x2',
        season: LATEST,
        name: 'Oswin Tarrant',
        teams: [{ teamId: second, lastGameOn: '2026-11-20' }],
      },
    ]);
    await confirm(db, mapped.id, 'x2');
    await db.transaction(async (tx) => markMappingToEstablish(tx, { playerId: searched.id }));

    await expect(playerMapping(searched.id)).resolves.toMatchObject({
      status: 'to_establish',
      candidates: [{ sourcePlayerRef: 'x1' }],
    });
    await expect(playerMapping(without.id)).resolves.toStrictEqual({
      status: 'to_establish',
      candidates: [],
      teamNames,
    });
    await expect(playerMapping(mapped.id)).resolves.toMatchObject({
      status: 'established',
      identity: { sourcePlayerRef: 'x2' },
    });
    await expect(playerMapping(UNKNOWN_PLAYER)).resolves.toStrictEqual({ status: 'not_recorded' });
  });

  it('says that no mapping is recorded for a player who has none', async () => {
    const player = await insertUnmappedPlayer(db, { displayName: NAME });
    await insertPlayer(db, { source: 'p01' });
    await db.delete(statsSourceMappings).where(eq(statsSourceMappings.playerId, player.id));

    await expect(playerMapping(player.id)).resolves.toStrictEqual({ status: 'not_recorded' });
  });

  it('says that the database is unavailable', async () => {
    vi.mocked(getDb).mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(playerMapping(UNKNOWN_PLAYER)).resolves.toStrictEqual({ status: 'unavailable' });
  });
});
