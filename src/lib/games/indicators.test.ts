import { eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  boxScores,
  createTestDatabase,
  games,
  playerDirectoryEntries,
  playerIndicators,
  playerTeamChanges,
  statsSourceMappings,
  statsSourceVersions,
  teamSourceRefs,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertBoxScores,
  insertLeagueSeason,
  insertPlayer,
  leaguePlayerId,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { markUnavailable } from './completeness';
import { refreshIndicators } from './indicators';
import { changeMapping, confirmMapping } from './mapping';
import { firstNbaGame, indicators } from './queries';

import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

const STATS_SOURCE = 'sportsdataverse_espn';
const HOUR_MS = 3_600_000;
// The instant of the fake clock: the invented league's 2025-26 season is over.
const START = toEpochMs(Date.UTC(2026, 10, 10, 12));
// A day whose season no stored span tells: neither 2026-27 nor 2027-28 is stored.
const UNREAD_DAY = toEpochMs(Date.UTC(2027, 11, 1, 12));
// The first season the invented league covers, and the chosen source's (CL-STA-12).
const FIRST_COVERED = '2024-25';
const OLDEST_SEASON = '1993-94';
const P03 = leaguePlayerId('p03');

describe('the stored indicators of the player page', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(START));
    await insertLeagueSeason(db, '2025-26');
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Follows p03 with his lines of `season`. */
  async function followIn(season: string): Promise<void> {
    await insertPlayer(db, { source: 'p03' });
    await insertBoxScores(db, { playerId: P03, source: 'p03', season });
  }

  async function refresh(now: EpochMs, firstCoveredSeason: string) {
    return db.transaction(async (tx) => refreshIndicators(tx, { now, firstCoveredSeason }));
  }

  async function stored() {
    const [row] = await db
      .select()
      .from(playerIndicators)
      .where(eq(playerIndicators.playerId, P03));
    return row;
  }

  /** Lists p03 in the directory of `season`, whose box scores were read at `readAt`. */
  async function listIn(season: string, readAt: number): Promise<void> {
    await db.insert(playerDirectoryEntries).values({
      statsSource: STATS_SOURCE,
      season,
      sourcePlayerRef: 'p03',
      displayName: 'Dario Castell',
      searchNames: ['dario castell'],
      fetchedAt: new Date(readAt),
    });
    await db.insert(statsSourceVersions).values({
      statsSource: STATS_SOURCE,
      resource: 'season_box_scores',
      season,
      fetchedAt: new Date(readAt),
    });
  }

  it('[STA-46] [STA-43] [CL-STA-21] stores the games played, average minutes and last game of the season covered, from stored lines', async () => {
    await followIn('2025-26');
    expect(await refresh(START, OLDEST_SEASON)).toStrictEqual({
      refreshed: [P03],
      seasonNotRead: [],
    });
    const row = await stored();
    // His nine lines of 2025-26 add up to 225.4 minutes.
    expect(row?.averageMinutesThisSeason).toBeCloseTo(225.4 / 9, 9);
    expect(row).toMatchObject({
      indicatorSeason: '2025-26',
      gamesPlayedThisSeason: 9,
      lastGamePlayedOn: '2025-11-17',
      consecutiveTeamGamesMissed: 0,
      computedAt: new Date(START),
    });
  });

  it('[STA-46] [CL-STA-04] counts the team games missed since his last game played, an unknown one included, and updates the stored row', async () => {
    await followIn('2025-26');
    await refresh(START, OLDEST_SEASON);
    await db.transaction(async (tx) => markUnavailable(tx, { now: START, timeZone: 'UTC' }));
    const lines = await db
      .select({
        id: boxScores.id,
        gameId: boxScores.gameId,
        minutes: boxScores.minutes,
        seconds: boxScores.seconds,
        at: games.scheduledStartAt,
      })
      .from(boxScores)
      .innerJoin(games, eq(games.id, boxScores.gameId))
      .where(eq(boxScores.status, 'complete'));
    const [first] = lines.toSorted((left, right) => left.at.getTime() - right.at.getTime());
    const later = lines.filter(({ id }) => id !== first?.id).map(({ id }) => id);
    await db.delete(boxScores).where(inArray(boxScores.id, later));
    await refresh(toEpochMs(START + HOUR_MS), OLDEST_SEASON);
    const row = await stored();
    expect(row?.averageMinutesThisSeason).toBeCloseTo(
      (first?.minutes ?? NaN) + (first?.seconds ?? NaN) / 60,
      9,
    );
    expect(row).toMatchObject({
      gamesPlayedThisSeason: 1,
      lastGamePlayedId: first?.gameId,
      lastGamePlayedOn: '2025-10-21',
      consecutiveTeamGamesMissed: 9,
      computedAt: new Date(START + HOUR_MS),
    });
  });

  it('[STA-46] [CL-STA-05] counts the games missed since his team history gave a player who has played none a team', async () => {
    const p07 = leaguePlayerId('p07');
    await insertPlayer(db, { source: 'p07' });
    const [team] = await db
      .select({ id: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, '5'));
    await db.insert(playerTeamChanges).values({
      playerId: p07,
      changedAt: new Date(Date.UTC(2025, 10, 1)),
      newTeamId: team?.id,
      origin: 'observed',
    });
    await refresh(START, OLDEST_SEASON);
    const [row] = await db
      .select()
      .from(playerIndicators)
      .where(eq(playerIndicators.playerId, p07));
    expect(row).toMatchObject({
      indicatorSeason: '2025-26',
      gamesPlayedThisSeason: 0,
      averageMinutesThisSeason: null,
      lastGamePlayedOn: null,
      consecutiveTeamGamesMissed: 6,
    });
  });

  it('[STA-47] [CL-STA-12] knows his first NBA game only once the box scores of every season listing him were read since his mapping', async () => {
    await insertLeagueSeason(db, FIRST_COVERED);
    await followIn('2025-26');
    await followIn(FIRST_COVERED);
    await listIn(FIRST_COVERED, START - HOUR_MS);
    await listIn('2025-26', START + HOUR_MS);
    await refresh(START, OLDEST_SEASON);
    expect(await stored()).toMatchObject({ firstNbaGameId: null, firstNbaGameOn: null });
    await db
      .update(statsSourceVersions)
      .set({ fetchedAt: new Date(START + HOUR_MS) })
      .where(eq(statsSourceVersions.season, FIRST_COVERED));
    await refresh(START, OLDEST_SEASON);
    expect(await stored()).toMatchObject({
      indicatorSeason: '2025-26',
      firstNbaGameOn: '2024-10-22',
    });
  });

  it('[STA-47] [CL-STA-12] says "date unknown" when his earliest listed season is the first one the source covers', async () => {
    await insertLeagueSeason(db, FIRST_COVERED);
    await followIn(FIRST_COVERED);
    await listIn(FIRST_COVERED, START + HOUR_MS);
    await refresh(START, FIRST_COVERED);
    expect(await stored()).toMatchObject({ firstNbaGameId: null, firstNbaGameOn: null });
  });

  it('[STA-46] [CL-STA-28] keeps the row of a player whose season the stored spans cannot tell', async () => {
    await followIn('2025-26');
    await insertPlayer(db, { source: 'p07' });
    expect(await refresh(UNREAD_DAY, OLDEST_SEASON)).toStrictEqual({
      refreshed: [],
      seasonNotRead: [P03, leaguePlayerId('p07')],
    });
    expect(await stored()).toBeUndefined();
  });

  it('[STA-46] [STA-47] [CL-JOU-11] forgets his indicators at a change of mapping, then stores those of the identity confirmed next', async () => {
    await followIn('2025-26');
    await insertPlayer(db, { source: 'p07' });
    await refresh(START, OLDEST_SEASON);
    expect(await indicators(db, P03)).toMatchObject({ gamesPlayedThisSeason: 9 });
    const changed = await db.transaction(async (tx) => changeMapping(tx, { playerId: P03 }));
    const kept = await db.select({ playerId: playerIndicators.playerId }).from(playerIndicators);
    expect({
      changed: changed.ok,
      row: await stored(),
      read: await indicators(db, P03),
      first: await firstNbaGame(db, P03),
      kept,
    }).toStrictEqual({
      changed: true,
      row: undefined,
      read: null,
      first: null,
      kept: [{ playerId: leaguePlayerId('p07') }],
    });

    // His namesake p02 is confirmed instead, and his lines of 2025-26 are read.
    await db.insert(playerDirectoryEntries).values({
      statsSource: STATS_SOURCE,
      season: '2025-26',
      sourcePlayerRef: 'p02',
      displayName: 'Dario Castell',
      searchNames: ['dario castell'],
      fetchedAt: new Date(START),
    });
    const confirmed = await db.transaction(async (tx) =>
      confirmMapping(tx, { playerId: P03, sourcePlayerRef: 'p02' }),
    );
    expect(confirmed).toStrictEqual({ ok: true, value: { formerLinesDeleted: 9 } });
    await insertBoxScores(db, { playerId: P03, source: 'p02', season: '2025-26' });
    await refresh(toEpochMs(START + HOUR_MS), OLDEST_SEASON);
    const back = await indicators(db, P03);
    // His namesake's ten lines of 2025-26 add up to 237.7 minutes.
    expect(back?.averageMinutesThisSeason).toBeCloseTo(237.7 / 10, 9);
    expect({ back, row: await stored() }).toMatchObject({
      back: {
        indicatorSeason: '2025-26',
        gamesPlayedThisSeason: 10,
        lastGamePlayedOn: '2025-11-17',
        consecutiveTeamGamesMissed: 0,
      },
      row: { computedAt: new Date(START + HOUR_MS) },
    });
  });

  it("[STA-46] [CL-JOU-11] gives no indicators for a player whose mapping is to establish, a row of his left over, while another player's mapping is established", async () => {
    await followIn('2025-26');
    await insertPlayer(db, { source: 'p07' });
    await refresh(START, OLDEST_SEASON);
    expect(await indicators(db, P03)).toMatchObject({ gamesPlayedThisSeason: 9 });
    await db
      .update(statsSourceMappings)
      .set({ status: 'to_establish', sourcePlayerRef: null, establishedAt: null })
      .where(eq(statsSourceMappings.playerId, P03));
    expect(await stored()).toMatchObject({ gamesPlayedThisSeason: 9 });
    expect({
      p03: await indicators(db, P03),
      p07: await indicators(db, leaguePlayerId('p07')),
    }).toStrictEqual({
      p03: null,
      p07: {
        indicatorSeason: '2025-26',
        gamesPlayedThisSeason: 0,
        averageMinutesThisSeason: null,
        lastGamePlayedId: null,
        lastGamePlayedOn: null,
        consecutiveTeamGamesMissed: 0,
      },
    });
  });

  it("[STA-46] [CL-STA-05] builds each player's stints from his own team history alone", async () => {
    await followIn('2025-26');
    const p07 = leaguePlayerId('p07');
    await insertPlayer(db, { source: 'p07' });
    // p03 joined the team of his lines, Lakeport, before the season: given to p07, who has
    // no team history, it would count each of its final games as one he missed.
    const [team] = await db
      .select({ id: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, '4'));
    await db.insert(playerTeamChanges).values({
      playerId: P03,
      changedAt: new Date(Date.UTC(2025, 9, 1)),
      newTeamId: team?.id,
      origin: 'observed',
    });
    await refresh(START, OLDEST_SEASON);
    const missed = await db
      .select({
        playerId: playerIndicators.playerId,
        missed: playerIndicators.consecutiveTeamGamesMissed,
      })
      .from(playerIndicators)
      .orderBy(playerIndicators.playerId);
    expect(missed).toStrictEqual([
      { playerId: P03, missed: 0 },
      { playerId: p07, missed: 0 },
    ]);
  });

  it('[STA-46] [STA-09] [CL-STA-03] counts in his average minutes a line past 48 minutes that the overtimes of its game allow', async () => {
    const p10 = leaguePlayerId('p10');
    await insertPlayer(db, { source: 'p10' });
    await insertBoxScores(db, { playerId: p10, source: 'p10', season: '2025-26' });
    // His Pine Valley plays one overtime at home in the second round: 53 minutes at most.
    const [overtime] = await db
      .select({ id: games.id, overtimeCount: games.overtimeCount })
      .from(games)
      .where(eq(games.sourceGameRef, '2025-26:r02:h2'));
    expect(overtime?.overtimeCount).toBe(1);
    const others = await db
      .select({ id: boxScores.id, gameId: boxScores.gameId })
      .from(boxScores)
      .where(eq(boxScores.playerId, p10));
    const removed = others.filter(({ gameId }) => gameId !== overtime?.id).map(({ id }) => id);
    await db.delete(boxScores).where(inArray(boxScores.id, removed));
    await db
      .update(boxScores)
      .set({ minutes: 50, seconds: 0 })
      .where(eq(boxScores.gameId, overtime?.id ?? 0));
    await refresh(START, OLDEST_SEASON);
    expect(await indicators(db, p10)).toMatchObject({
      gamesPlayedThisSeason: 1,
      averageMinutesThisSeason: 50,
      lastGamePlayedId: overtime?.id,
    });
  });

  it('[STA-46] stores nothing while no player has an established mapping', async () => {
    expect(await refresh(START, OLDEST_SEASON)).toStrictEqual({ refreshed: [], seasonNotRead: [] });
  });
});
