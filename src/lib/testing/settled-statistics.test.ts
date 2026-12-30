import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  boxScores,
  createTestDatabase,
  eventSources,
  fetchQueueItems,
  followedPlayers,
  games,
  generalTrends,
  playerDirectoryEntries,
  playerIndicators,
  playerTeamChanges,
  profileValueVersions,
  sensitivityProfiles,
  serveTestDatabase,
  statsSourceMappings,
  statsSourceVersions,
  teams,
} from '@/lib/db';
import { storeDirectory } from '@/lib/games';
import { err } from '@/lib/result';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { insertHistoricalEvent } from './factories/events';
import { insertBoxScores, insertLeagueSeason } from './factories/games';
import { insertPlayer, insertUnmappedPlayer } from './factories/players';
import { insertValueVersion } from './factories/profiles';
import { settle } from './fixed-point';
import { profiledPlayer } from './scenarios';
import {
  citeEvent,
  settleCalculations,
  settleStatistics,
  withSettledStatistics,
} from './settled-statistics';
import { DATABASE_TEST_TIMEOUT_MS } from './timeouts';

import type { Database } from '@/lib/db';
import type { StatsSourceAccess } from '@/lib/stats-source';

vi.mock(import('@/lib/stats-source'), async (importOriginal) => {
  const original = await importOriginal();
  const access = (): StatsSourceAccess => ({ ok: true, source: original.fakeStatsSource() });
  return { ...original, statsSource: vi.fn(access) };
});
vi.mock(import('@/lib/link-check'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, linkCheck: vi.fn(() => original.fakeLinkCheck()) };
});
// No value of the database makes the games module refuse what the seed writes: the one test
// of a refusal gives it.
vi.mock(import('@/lib/games'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, storeDirectory: vi.fn(original.storeDirectory) };
});

// An instant after every game that the invented league has played.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
const AN_ID: unknown = expect.any(Number);
const EARLIER = toEpochMs(Date.UTC(2026, 5, 1));
// The settling of a real update runs several passes over the whole league.
const PASSES_TIMEOUT_MS = 2 * DATABASE_TEST_TIMEOUT_MS;

/** Every row that the statistics of the players hold, table by table. */
async function statisticsRows(db: Database) {
  return {
    players: await db.select().from(followedPlayers).orderBy(asc(followedPlayers.id)),
    mappings: await db.select().from(statsSourceMappings).orderBy(asc(statsSourceMappings.id)),
    teams: await db.select().from(teams).orderBy(asc(teams.id)),
    changes: await db.select().from(playerTeamChanges).orderBy(asc(playerTeamChanges.id)),
    games: await db.select().from(games).orderBy(asc(games.id)),
    lines: await db.select().from(boxScores).orderBy(asc(boxScores.id)),
    directory: await db
      .select()
      .from(playerDirectoryEntries)
      .orderBy(asc(playerDirectoryEntries.id)),
    indicators: await db.select().from(playerIndicators).orderBy(asc(playerIndicators.playerId)),
  };
}

describe('the settled statistics', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(AT));
    // The backup of a pass reads it through `getDirectDb()`.
    const stopServing = serveTestDatabase(database);
    return async () => {
      stopServing();
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[JOU-13] [STA-46] gives a mapped player his team, its history, his lines of the three seasons and his indicators, and queues no read', async () => {
    const { id: playerId } = await insertPlayer(db, { source: 'p01' });

    await settleStatistics(db);

    const { gamesPlayedThisSeason } = playerIndicators;
    const shown = db
      .select({ team: teams.name, games: gamesPlayedThisSeason })
      .from(playerIndicators)
      .innerJoin(followedPlayers, eq(followedPlayers.id, playerIndicators.playerId))
      .innerJoin(teams, eq(teams.id, followedPlayers.currentTeamId));
    await expect(shown).resolves.toStrictEqual([{ team: 'Harbor City Herons', games: 7 }]);
    await expect(db.$count(playerTeamChanges)).resolves.toBe(1);
    const seasons = await db
      .selectDistinct({ season: games.season })
      .from(boxScores)
      .innerJoin(games, eq(games.id, boxScores.gameId))
      .where(eq(boxScores.playerId, playerId))
      .orderBy(asc(games.season));
    expect(seasons.map(({ season }) => season)).toStrictEqual(['2024-25', '2025-26', '2026-27']);
    const placeholder = db
      .select({ day: games.gameDayOn, phase: games.phase, home: games.homeTeamId })
      .from(games)
      .where(eq(games.gameDayOn, '2026-11-19'));
    await expect(placeholder).resolves.toStrictEqual([
      { day: '2026-11-19', phase: 'play_in', home: null },
    ]);
    await expect(db.$count(fetchQueueItems)).resolves.toBe(0);
  });

  it('[JOU-08] gives a team that moved the name of its latest season', async () => {
    await insertPlayer(db, { source: 'p05' });

    await settleStatistics(db);

    const rows = await db.select({ name: teams.name }).from(teams);
    expect(rows.map(({ name }) => name)).toContain('Ridgeview Gulls');
    expect(rows.map(({ name }) => name)).not.toContain('Seaport Gulls');
  });

  it('leaves a player without a mapping as he is, and keeps the lines of one whose reference the league does not know', async () => {
    const unmapped = await insertUnmappedPlayer(db, { displayName: 'Corvin Ashdale' });
    const { id: playerId } = await insertPlayer(db, { source: 'p02' });
    await insertLeagueSeason(db, '2024-25');
    const lines = await insertBoxScores(db, { playerId, source: 'p02', season: '2024-25' });
    await db
      .update(statsSourceMappings)
      .set({ sourcePlayerRef: 'a-reference-of-his-own' })
      .where(eq(statsSourceMappings.playerId, playerId));

    await settleStatistics(db);

    await expect(
      db
        .select({ team: followedPlayers.currentTeamId })
        .from(followedPlayers)
        .where(eq(followedPlayers.id, unmapped.id)),
    ).resolves.toStrictEqual([{ team: null }]);
    await expect(db.$count(boxScores, eq(boxScores.status, 'complete'))).resolves.toBe(lines);
    await expect(
      db
        .select({ readAt: statsSourceMappings.playerFileReadAt })
        .from(statsSourceMappings)
        .where(eq(statsSourceMappings.playerId, playerId)),
    ).resolves.toStrictEqual([{ readAt: null }]);
  });

  it('[STA-46] [CL-STA-12] says that the box scores of each covered season were read at its instant, without a version, in place of an earlier read', async () => {
    await db.insert(statsSourceVersions).values({
      statsSource: 'sportsdataverse_espn',
      resource: 'season_box_scores',
      season: '2026-27',
      version: 'v7',
      fetchedAt: new Date(EARLIER),
    });

    await settleStatistics(db);

    const { season, version, fetchedAt } = statsSourceVersions;
    await expect(
      db
        .select({ season, version, fetchedAt })
        .from(statsSourceVersions)
        .where(eq(statsSourceVersions.resource, 'season_box_scores'))
        .orderBy(asc(season)),
    ).resolves.toStrictEqual([
      { season: '2024-25', version: null, fetchedAt: new Date(AT) },
      { season: '2025-26', version: null, fetchedAt: new Date(AT) },
      { season: '2026-27', version: null, fetchedAt: new Date(AT) },
    ]);
  });

  it('changes nothing when it is applied again', async () => {
    await insertPlayer(db, { source: 'p01' });
    await insertPlayer(db, { source: 'p08' });
    await settleStatistics(db);
    const once = await statisticsRows(db);

    await settleStatistics(db);

    await expect(statisticsRows(db)).resolves.toStrictEqual(once);
  });

  it(
    '[STA-32] changes nothing after a real update of the same players',
    async () => {
      await insertPlayer(db, { source: 'p01' });
      await insertPlayer(db, { source: 'p04' });
      await settle(db, 1);
      const updated = await statisticsRows(db);
      expect(updated.indicators).toHaveLength(2);

      await settleStatistics(db);

      await expect(statisticsRows(db)).resolves.toStrictEqual(updated);
    },
    PASSES_TIMEOUT_MS,
  );

  it('fails, naming the refusal, when the games module refuses what it writes', async () => {
    const teamsRefused = ['99'];
    vi.mocked(storeDirectory).mockResolvedValueOnce(
      err({ kind: 'unknown_teams', teams: teamsRefused }),
    );

    await expect(settleStatistics(db)).rejects.toThrow(
      'The directory of 2024-25 was refused: {"kind":"unknown_teams","teams":["99"]}',
    );
  });

  it('applies a scenario before it settles the statistics of the player it writes', async () => {
    await withSettledStatistics(async (database) => insertPlayer(database, { source: 'p09' }))(db);

    await expect(
      db
        .select({ team: teams.name })
        .from(followedPlayers)
        .innerJoin(teams, eq(teams.id, followedPlayers.currentTeamId)),
    ).resolves.toStrictEqual([{ team: 'Redstone Comets' }]);
  });
});

describe('the settled calculations', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(AT));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[SEN-19] [SEN-28] [SEN-31] writes his profile and the trend in three views, and one value version of each historical-only view in place of the earlier ones', async () => {
    const { player } = await profiledPlayer(db);
    const scope = { playerId: player.id, eventTypeId: 'media-storm' };
    const first = await settleCalculations(db, { ...scope, effectiveAt: EARLIER });
    const earlier = await db.select().from(profileValueVersions);
    expect(earlier.map(({ effectiveAt }) => effectiveAt)).toStrictEqual([
      new Date(EARLIER),
      new Date(EARLIER),
    ]);

    await expect(settleCalculations(db, scope)).resolves.toStrictEqual(first);

    const profiles = await db
      .select({ id: sensitivityProfiles.id, view: sensitivityProfiles.view })
      .from(sensitivityProfiles)
      .orderBy(asc(sensitivityProfiles.view));
    const trends = await db
      .select({ id: generalTrends.id, view: generalTrends.view })
      .from(generalTrends)
      .orderBy(asc(generalTrends.view));
    expect({ profiles, trends }).toStrictEqual({
      profiles: [
        { id: first.profileId, view: 'all_cases' },
        { id: AN_ID, view: 'historical_only' },
        { id: AN_ID, view: 'tracked_only' },
      ],
      trends: [
        { id: first.trendId, view: 'all_cases' },
        { id: AN_ID, view: 'historical_only' },
        { id: AN_ID, view: 'tracked_only' },
      ],
    });
    const versions = await db.select().from(profileValueVersions);
    expect(versions.map(({ effectiveAt }) => effectiveAt)).toStrictEqual([
      new Date(AT),
      new Date(AT),
    ]);
  });

  it('keeps the value versions of the other views', async () => {
    const { player } = await profiledPlayer(db);
    const scope = { playerId: player.id, eventTypeId: 'media-storm' };
    const { trendId } = await settleCalculations(db, scope);
    const ofDefault = await insertValueVersion(db, { subject: { trendId }, effectiveAt: EARLIER });

    await settleCalculations(db, scope);

    const versions = await db.select({ id: profileValueVersions.id }).from(profileValueVersions);
    expect(versions).toContainEqual({ id: ofDefault.id });
    expect(versions).toHaveLength(3);
  });

  it('[IMP-18] cites an event for one article of its day, which its import brought and whose link was checked', async () => {
    const { player, imported } = await profiledPlayer(db);
    const event = await insertHistoricalEvent(db, {
      playerId: player.id,
      originImportId: imported.id,
      overrides: { referenceDateOn: '2025-02-03' },
    });

    await citeEvent(db, event);

    await expect(
      db.select().from(eventSources).where(eq(eventSources.playerEventId, event.id)),
    ).resolves.toMatchObject([
      {
        url: 'https://news.example.com/media-storm/2025-02-03',
        publicationDateOn: '2025-02-03',
        addedByImportId: imported.id,
        linkCheckedAt: new Date(AT),
      },
    ]);
  });
});
