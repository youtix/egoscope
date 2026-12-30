import { and, asc, eq, inArray, notInArray, sql } from 'drizzle-orm';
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
import { mappedPlayers, refreshIndicators } from './indicators';
import { changeMapping, confirmMapping } from './mapping';
import { firstNbaGame, indicators } from './queries';

import type { Database, Transaction } from '@/lib/db';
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
// A day before the first game of 2025-26, whose ten games of team 4 are all final at `START`.
const BEFORE_SEASON = Date.UTC(2025, 9, 1);
const P03 = leaguePlayerId('p03');
const P07 = leaguePlayerId('p07');
const P10 = leaguePlayerId('p10');
// What a refresh answers when it writes the row of p03 alone, and when it writes none.
const P03_ALONE = { refreshed: [P03], seasonNotRead: [] };
const NO_ROW = { refreshed: [], seasonNotRead: [] };
// The two locking reads of the derivations, as the database receives them (CL-JOU-11).
const PLAYERS_LOCK = 'select "id" from "followed_players" for key share skip locked';
const MAPPINGS_READ =
  'select "player_id", "source_player_ref" from "stats_source_mappings" where ("stats_source_mappings"."stats_source" = $1 and "stats_source_mappings"."status" = $2 and "stats_source_mappings"."player_id" in ($3, $4)) order by "stats_source_mappings"."player_id" asc for share skip locked';

type Statement = Readonly<{ query: string; params: readonly unknown[] }>;

/** Notes every statement that `session` sends from now on, as its query logger receives it. */
function recordStatements(session: Transaction, statements: Statement[]): void {
  Object.assign(session._.session, {
    logger: {
      logQuery: (query: string, params: readonly unknown[]) => {
        statements.push({ query, params });
      },
    },
  });
}

/** A role of the name `role`, with every right on the public schema, for a row-level security policy to bind. */
async function createWatcherRole(db: Database, role: string): Promise<void> {
  const name = sql.identifier(role);
  await db.execute(sql`create role ${name}`);
  await db.execute(sql`grant usage on schema public to ${name}`);
  await db.execute(sql`grant all on all tables in schema public to ${name}`);
  await db.execute(sql`grant all on all sequences in schema public to ${name}`);
}

type PlayerLine = Readonly<{
  id: number;
  gameId: number;
  overtimeCount: number | null;
  sourceGameRef: string;
}>;

const idsOf = (lines: readonly PlayerLine[]) => lines.map(({ id }) => id);

/** The line of the game with one overtime, and the line of the latest other game, of `lines` by start. */
function overtimeLineAndLatest(lines: readonly PlayerLine[]): readonly [PlayerLine, PlayerLine] {
  const overtime = lines.find(({ sourceGameRef }) => sourceGameRef === '2025-26:r02:h2');
  const latest = lines.findLast(({ gameId }) => gameId !== overtime?.gameId);
  if (overtime === undefined || latest === undefined) {
    throw new Error('the invented player lacks the lines that the probe keeps');
  }
  return [overtime, latest];
}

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

  async function stored(playerId = P03) {
    const [row] = await db
      .select()
      .from(playerIndicators)
      .where(eq(playerIndicators.playerId, playerId));
    return row;
  }

  /** Lists `sourcePlayerRef`, p03 or their namesake p02, in the directory of `season`. */
  async function listInDirectory(sourcePlayerRef: 'p02' | 'p03', season: string): Promise<void> {
    await db.insert(playerDirectoryEntries).values({
      statsSource: STATS_SOURCE,
      season,
      sourcePlayerRef,
      displayName: 'Dario Castell',
      searchNames: ['dario castell'],
      fetchedAt: new Date(START),
    });
  }

  /** Says that the box scores of `season` were read at `readAt`. */
  async function boxScoresReadAt(season: string, readAt: number): Promise<void> {
    await db.insert(statsSourceVersions).values({
      statsSource: STATS_SOURCE,
      resource: 'season_box_scores',
      season,
      fetchedAt: new Date(readAt),
    });
  }

  /** Lists p03 in the directory of `season`, whose box scores were read at `readAt`. */
  async function listIn(season: string, readAt: number): Promise<void> {
    await listInDirectory('p03', season);
    await boxScoresReadAt(season, readAt);
  }

  /** Records that the player joined the team that the source names `sourceTeamRef`. */
  async function joinTeam(playerId: string, sourceTeamRef: string, joinedAt: number) {
    const [team] = await db
      .select({ id: teamSourceRefs.teamId })
      .from(teamSourceRefs)
      .where(eq(teamSourceRefs.sourceTeamRef, sourceTeamRef));
    await db.insert(playerTeamChanges).values({
      playerId,
      changedAt: new Date(joinedAt),
      newTeamId: team?.id,
      origin: 'observed',
    });
  }

  /** The player's complete lines, the earliest game first. */
  async function linesByStart(playerId: string) {
    return db
      .select({
        id: boxScores.id,
        gameId: boxScores.gameId,
        minutes: boxScores.minutes,
        seconds: boxScores.seconds,
        overtimeCount: games.overtimeCount,
        sourceGameRef: games.sourceGameRef,
      })
      .from(boxScores)
      .innerJoin(games, eq(games.id, boxScores.gameId))
      .where(and(eq(boxScores.playerId, playerId), eq(boxScores.status, 'complete')))
      .orderBy(asc(games.scheduledStartAt));
  }

  it('[STA-46] [STA-43] [CL-STA-21] stores the games played, average minutes and last game of the season covered, from stored lines', async () => {
    await followIn('2025-26');
    expect(await refresh(START, OLDEST_SEASON)).toStrictEqual(P03_ALONE);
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
    const [first, ...later] = await linesByStart(P03);
    await db.delete(boxScores).where(inArray(boxScores.id, idsOf(later)));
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
    await insertPlayer(db, { source: 'p07' });
    await joinTeam(P07, '5', Date.UTC(2025, 10, 1));
    await refresh(START, OLDEST_SEASON);
    expect(await stored(P07)).toMatchObject({
      indicatorSeason: '2025-26',
      gamesPlayedThisSeason: 0,
      averageMinutesThisSeason: null,
      lastGamePlayedOn: null,
      consecutiveTeamGamesMissed: 6,
    });
  });

  it('[STA-46] [CL-STA-12] writes no row for a listed player while the box scores of the season covered are not read, or were read before the mapping', async () => {
    await insertPlayer(db, { source: 'p03' });
    await joinTeam(P03, '4', BEFORE_SEASON);
    await listInDirectory('p03', '2025-26');
    const notRead = await refresh(START, OLDEST_SEASON);
    const rowNotRead = await stored();
    await boxScoresReadAt('2025-26', START - HOUR_MS);

    expect([notRead, await refresh(START, OLDEST_SEASON)]).toStrictEqual([NO_ROW, NO_ROW]);
    expect([rowNotRead, await stored()]).toStrictEqual([undefined, undefined]);
    expect(await indicators(db, P03)).toBeNull();
  });

  it('[STA-46] [CL-STA-12] writes the row of a listed player once the box scores of the season covered were read since the mapping', async () => {
    await followIn('2025-26');
    await joinTeam(P03, '4', BEFORE_SEASON);
    await listIn('2025-26', START + HOUR_MS);
    const lines = await linesByStart(P03);
    const latest = lines.slice(-3);
    await db.delete(boxScores).where(notInArray(boxScores.id, idsOf(latest)));
    for (const [index, { id }] of latest.entries()) {
      const minutes = 30 + 2 * index;
      await db.update(boxScores).set({ minutes, seconds: 0 }).where(eq(boxScores.id, id));
    }

    expect(await refresh(START, OLDEST_SEASON)).toStrictEqual(P03_ALONE);
    expect(await stored()).toMatchObject({
      indicatorSeason: '2025-26',
      gamesPlayedThisSeason: 3,
      averageMinutesThisSeason: 32,
      lastGamePlayedOn: '2025-11-17',
      consecutiveTeamGamesMissed: 0,
    });
  });

  it('[STA-46] keeps the row of a player unchanged until the box scores of the new season covered are read', async () => {
    await followIn('2025-26');
    await refresh(START, OLDEST_SEASON);
    const before = await stored();
    expect(before).toMatchObject({ indicatorSeason: '2025-26', gamesPlayedThisSeason: 9 });
    await insertLeagueSeason(db, '2026-27');
    await listInDirectory('p03', '2026-27');

    const later = toEpochMs(START + HOUR_MS);
    expect(await refresh(later, OLDEST_SEASON)).toStrictEqual(NO_ROW);
    expect(await stored()).toStrictEqual(before);

    await boxScoresReadAt('2026-27', later);
    await refresh(later, OLDEST_SEASON);
    expect(await stored()).toMatchObject({
      indicatorSeason: '2026-27',
      gamesPlayedThisSeason: 0,
      computedAt: new Date(later),
    });
  });

  it('[STA-46] [CL-STA-21] writes the row of a player whom the season covered does not list, an older season still to read', async () => {
    await insertPlayer(db, { source: 'p03' });
    await joinTeam(P03, '4', BEFORE_SEASON);
    await insertLeagueSeason(db, FIRST_COVERED);
    await listInDirectory('p03', FIRST_COVERED);

    expect(await refresh(START, OLDEST_SEASON)).toStrictEqual(P03_ALONE);
    expect(await stored()).toMatchObject({
      indicatorSeason: '2025-26',
      gamesPlayedThisSeason: 0,
      averageMinutesThisSeason: null,
      consecutiveTeamGamesMissed: 10,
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
      seasonNotRead: [P03, P07],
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
      kept: [{ playerId: P07 }],
    });

    // His namesake p02 is confirmed instead, and his lines of 2025-26 are read.
    await listInDirectory('p02', '2025-26');
    const confirmed = await db.transaction(async (tx) =>
      confirmMapping(tx, { playerId: P03, sourcePlayerRef: 'p02' }),
    );
    expect(confirmed).toStrictEqual({ ok: true, value: { formerLinesDeleted: 9 } });
    await insertBoxScores(db, { playerId: P03, source: 'p02', season: '2025-26' });
    await boxScoresReadAt('2025-26', START + HOUR_MS);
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
      p07: await indicators(db, P07),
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
    await insertPlayer(db, { source: 'p07' });
    // p03 joined the team of his lines, Lakeport, before the season: given to p07, who has
    // no team history, it would count each of its final games as one he missed.
    await joinTeam(P03, '4', BEFORE_SEASON);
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
      { playerId: P07, missed: 0 },
    ]);
  });

  it('[STA-46] [STA-09] [CL-STA-03] counts in his average minutes a line past 48 minutes that the overtimes of its game allow', async () => {
    await insertPlayer(db, { source: 'p10' });
    await insertBoxScores(db, { playerId: P10, source: 'p10', season: '2025-26' });
    // His Pine Valley plays one overtime at home in the second round: 53 minutes at most.
    const [overtime] = await db
      .select({ id: games.id, overtimeCount: games.overtimeCount })
      .from(games)
      .where(eq(games.sourceGameRef, '2025-26:r02:h2'));
    expect(overtime?.overtimeCount).toBe(1);
    const others = await linesByStart(P10);
    const removed = others.filter(({ gameId }) => gameId !== overtime?.id).map(({ id }) => id);
    await db.delete(boxScores).where(inArray(boxScores.id, removed));
    await db
      .update(boxScores)
      .set({ minutes: 50, seconds: 0 })
      .where(eq(boxScores.gameId, overtime?.id ?? 0));
    await refresh(START, OLDEST_SEASON);
    expect(await indicators(db, P10)).toMatchObject({
      gamesPlayedThisSeason: 1,
      averageMinutesThisSeason: 50,
      lastGamePlayedId: overtime?.id,
    });
  });

  it('[STA-46] [STA-09] [CL-STA-03] [CL-STA-21] leaves out of his average minutes a line past 48 minutes in a game without overtime, which still counts as his last game played', async () => {
    await insertPlayer(db, { source: 'p10' });
    await insertBoxScores(db, { playerId: P10, source: 'p10', season: '2025-26' });
    const [overtime, latest] = overtimeLineAndLatest(await linesByStart(P10));
    expect([overtime.overtimeCount, latest.overtimeCount]).toStrictEqual([1, 0]);
    await db
      .delete(boxScores)
      .where(and(eq(boxScores.playerId, P10), notInArray(boxScores.id, [overtime.id, latest.id])));
    await db
      .update(boxScores)
      .set({ minutes: 50, seconds: 0 })
      .where(eq(boxScores.id, overtime.id));
    await db.update(boxScores).set({ minutes: 49, seconds: 0 }).where(eq(boxScores.id, latest.id));
    await refresh(START, OLDEST_SEASON);
    expect(await indicators(db, P10)).toMatchObject({
      gamesPlayedThisSeason: 2,
      averageMinutesThisSeason: 50,
      lastGamePlayedId: latest.gameId,
    });
  });

  it('[STA-46] [CL-JOU-11] locks the players’ rows for key share, then reads their established mappings for share, in ascending player id, before any line, waiting for neither', async () => {
    await followIn('2025-26');
    await insertPlayer(db, { source: 'p07' });
    const statements: Statement[] = [];
    const players = await db.transaction(async (tx) => {
      recordStatements(tx, statements);
      return mappedPlayers(tx);
    });

    expect(players.map(({ playerId }) => playerId)).toStrictEqual(
      [P03, P07].toSorted((left, right) => left.localeCompare(right, 'en')),
    );
    expect(statements.slice(0, 2)).toStrictEqual([
      { query: PLAYERS_LOCK, params: [] },
      { query: MAPPINGS_READ, params: [STATS_SOURCE, 'established', P03, P07] },
    ]);
  });

  it('[STA-46] [CL-JOU-11] derives the indicators under the share lock of the mappings: a policy shows a mapping only to a transaction that holds a row lock on the table', async () => {
    // A role under a policy that hides every mapping from a transaction that holds no row
    // share lock on the table, which every select … for share takes: a read made without
    // the lock would find no mapping.
    await followIn('2025-26');
    await createWatcherRole(db, 'mapping_lock_watcher');
    await db.execute(sql`alter table stats_source_mappings enable row level security`);
    await db.execute(
      sql`create policy mappings_under_row_lock on stats_source_mappings using (exists (select 1 from pg_locks where locktype = 'relation' and relation = 'stats_source_mappings'::regclass and mode = 'RowShareLock' and pid = pg_backend_pid() and granted))`,
    );

    const refreshed = await db.transaction(async (tx) => {
      await tx.execute(sql`set local role mapping_lock_watcher`);
      return refreshIndicators(tx, { now: START, firstCoveredSeason: OLDEST_SEASON });
    });

    expect(refreshed).toStrictEqual(P03_ALONE);
    expect(await stored()).toMatchObject({ gamesPlayedThisSeason: 9 });
  });

  it.each([
    { held: 'row', table: 'followed_players', key: 'id' },
    { held: 'mapping', table: 'stats_source_mappings', key: 'player_id' },
  ])(
    '[STA-46] [CL-JOU-11] leaves a player whose $held another transaction holds out of the derivations, which keep the row he has and refresh the others',
    async ({ table, key }) => {
      // A locking read passes the policies for update as well as those for select: this pair
      // keeps p07's row out of the locking read, as `skip locked` does with a row held
      // elsewhere, and leaves it to every other read.
      await followIn('2025-26');
      await insertPlayer(db, { source: 'p07' });
      await refresh(START, OLDEST_SEASON);
      await createWatcherRole(db, 'held_row_watcher');
      await db.execute(sql`alter table ${sql.identifier(table)} enable row level security`);
      await db.execute(
        sql`create policy every_row_read on ${sql.identifier(table)} for select using (true)`,
      );
      // A policy takes no parameter: the invented identifier is written into its text.
      const held = sql.raw(`'${P07}'`);
      await db.execute(
        sql`create policy rows_not_held on ${sql.identifier(table)} for update using (${sql.identifier(key)} <> ${held})`,
      );

      const refreshed = await db.transaction(async (tx) => {
        await tx.execute(sql`set local role held_row_watcher`);
        return refreshIndicators(tx, {
          now: toEpochMs(START + HOUR_MS),
          firstCoveredSeason: OLDEST_SEASON,
        });
      });

      expect(refreshed).toStrictEqual(P03_ALONE);
      const rows = await db
        .select({ id: playerIndicators.playerId, at: playerIndicators.computedAt })
        .from(playerIndicators);
      expect(Object.fromEntries(rows.map(({ id, at }) => [id, at.getTime()]))).toStrictEqual({
        [P03]: START + HOUR_MS,
        [P07]: START,
      });
    },
  );

  it('[STA-47] [CL-JOU-11] writes no row for a player whose mapping a change reopened, so that no reader takes the former identity’s first NBA game', async () => {
    await insertLeagueSeason(db, FIRST_COVERED);
    await followIn('2025-26');
    await followIn(FIRST_COVERED);
    await listIn(FIRST_COVERED, START + HOUR_MS);
    await listIn('2025-26', START + HOUR_MS);
    await insertPlayer(db, { source: 'p07' });
    await refresh(START, OLDEST_SEASON);
    expect(await firstNbaGame(db, P03)).toMatchObject({ firstNbaGameOn: '2024-10-22' });

    await db.transaction(async (tx) => changeMapping(tx, { playerId: P03 }));
    const refreshed = await refresh(toEpochMs(START + HOUR_MS), OLDEST_SEASON);

    expect({ refreshed, row: await stored(), first: await firstNbaGame(db, P03) }).toStrictEqual({
      refreshed: { refreshed: [P07], seasonNotRead: [] },
      row: undefined,
      first: null,
    });
  });

  it('[STA-46] stores nothing while no player has an established mapping', async () => {
    expect(await refresh(START, OLDEST_SEASON)).toStrictEqual(NO_ROW);
  });
});
