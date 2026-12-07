import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, games, seasons, series, teams } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { gameDay, toEpochMs } from '@/lib/time';

import { calendarWarnings, coveredFromSeason } from './calendar-warnings';

import type { CalendarFacts } from './calendar-warnings';
import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

/** An instant of `year`, `month` (1 to 12) and `day`, at 19:00 UTC, which is that day US Eastern. */
const on = (year: number, month: number, day: number) =>
  toEpochMs(Date.UTC(year, month - 1, day, 19));

const SOURCE = { statsSource: 'sportsdataverse_espn' } as const;
// A season whose games were read, with lines in the regular season, or without any line.
const READ_WITHOUT_LINES = { ...SOURCE, coverageFetchedAt: new Date(on(1996, 7, 1)) };
const READ_WITH_LINES = { ...READ_WITHOUT_LINES, phasesWithLines: ['regular_season' as const] };

/** The facts of a profile of `calendarDerivation`, his birthday recorded and his first game unknown, from 1993-94. */
function factsOf(calendarDerivation: CalendarFacts['calendarDerivation']): CalendarFacts {
  return {
    calendarDerivation,
    birthdayMonth: 10,
    firstNbaSeason: null,
    firstCoveredSeason: '1993-94',
  };
}

/** A fresh database with two teams, closed when the test ends. */
async function openDatabase(): Promise<
  Readonly<{ db: Database; pair: readonly [number, number] }>
> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  const [home, away] = await database.db
    .insert(teams)
    .values([
      { abbreviation: 'HCH', name: 'Harbor City Herons' },
      { abbreviation: 'RSC', name: 'Redstone Comets' },
    ])
    .returning({ id: teams.id });
  return { db: database.db, pair: [home?.id ?? 0, away?.id ?? 0] };
}

/** A game of the two teams starting at `at`, final unless it is still to play. */
function gameAt(at: EpochMs, pair: readonly [number, number], status: 'final' | 'scheduled') {
  const startAt = new Date(at);
  const isFinal = status === 'final';
  return {
    ...SOURCE,
    sourceGameRef: `game-${String(at)}`,
    status,
    scheduledStartAt: startAt,
    gameDayOn: gameDay(at),
    homeTeamId: pair[0],
    awayTeamId: pair[1],
    homeScore: isFinal ? 101 : null,
    awayScore: isFinal ? 99 : null,
    lastFetchedAt: startAt,
    scheduleChangedAt: startAt,
  };
}

/** Stores `season`, read as `read`, with a final regular-season game at `at`. */
async function storeSeason(
  { db, pair }: Readonly<{ db: Database; pair: readonly [number, number] }>,
  { season, read, at }: Readonly<{ season: string; read: typeof READ_WITHOUT_LINES; at: EpochMs }>,
): Promise<void> {
  await db.insert(seasons).values({ season, ...read });
  await db.insert(games).values({ ...gameAt(at, pair, 'final'), season, phase: 'regular_season' });
}

describe('the first covered season', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[CL-STA-22] [CL-STA-24] names the source’s first season, 1993-94, while no season is stored, and the former-team mention with it', async () => {
    const { db } = await openDatabase();
    const season = await coveredFromSeason(db, on(1993, 7, 1));

    expect(season).toBe('1993-94');
    expect(
      calendarWarnings({ ...factsOf('former_team'), firstCoveredSeason: season }),
    ).toStrictEqual([{ kind: 'team_history_from', season: '1993-94' }]);
  });

  it('[CL-STA-22] names the source’s first season while the history down to it is read, whatever the later seasons’ coverage', async () => {
    const stored = await openDatabase();
    await storeSeason(stored, {
      season: '1994-95',
      read: READ_WITHOUT_LINES,
      at: on(1994, 11, 10),
    });
    await storeSeason(stored, { season: '1995-96', read: READ_WITH_LINES, at: on(1995, 11, 10) });

    await expect(coveredFromSeason(stored.db, on(1996, 1, 15))).resolves.toBe('1993-94');
  });

  it('[CL-STA-24] answers null while the statistics source is not configured, and no calendar warning follows', async () => {
    const stored = await openDatabase();
    // A season with lines is stored, so the answer comes from the source alone.
    await storeSeason(stored, { season: '1995-96', read: READ_WITH_LINES, at: on(1995, 11, 10) });
    vi.resetModules();
    vi.stubEnv('LOG_LEVEL', 'INFO');
    const unconfigured = await import('./calendar-warnings');
    const season = await unconfigured.coveredFromSeason(stored.db, on(1996, 1, 15));

    expect(season).toBeNull();
    expect(
      calendarWarnings({ ...factsOf('former_team'), firstCoveredSeason: season }),
    ).toStrictEqual([]);
  });

  it('[CL-STA-22] [CL-STA-30] names the earliest covered season after the source’s first one, stored, read without any line and ended', async () => {
    const stored = await openDatabase();
    await storeSeason(stored, {
      season: '1993-94',
      read: READ_WITHOUT_LINES,
      at: on(1993, 11, 10),
    });
    await storeSeason(stored, {
      season: '1994-95',
      read: READ_WITHOUT_LINES,
      at: on(1994, 11, 10),
    });
    await storeSeason(stored, { season: '1995-96', read: READ_WITH_LINES, at: on(1995, 11, 10) });

    await expect(coveredFromSeason(stored.db, on(1996, 1, 15))).resolves.toBe('1995-96');
  });

  it('[CL-STA-22] [CL-STA-30] names the season after the source’s first one while its games are not read, the first one read without any line and ended', async () => {
    const stored = await openDatabase();
    await storeSeason(stored, {
      season: '1993-94',
      read: READ_WITHOUT_LINES,
      at: on(1993, 11, 10),
    });
    // The next season is in progress, its schedule stored and its games not read yet.
    await stored.db.insert(seasons).values({ season: '1994-95', ...SOURCE });
    await stored.db.insert(games).values({
      ...gameAt(on(1995, 2, 1), stored.pair, 'scheduled'),
      season: '1994-95',
      phase: 'regular_season',
    });

    await expect(coveredFromSeason(stored.db, on(1995, 1, 15))).resolves.toBe('1994-95');
  });

  it('[CL-STA-22] [CL-STA-30] answers null when no stored season from the source’s first one on is covered', async () => {
    const stored = await openDatabase();
    const [teamA, teamB] = stored.pair;
    await storeSeason(stored, {
      season: '1993-94',
      read: READ_WITHOUT_LINES,
      at: on(1993, 11, 10),
    });
    // Its Finals, won in one game on 10 June 1994, close it.
    const [finals] = await stored.db
      .insert(series)
      .values({
        season: '1993-94',
        phase: 'playoffs',
        round: 'finals',
        teamAId: teamA,
        teamBId: teamB,
        winsNeeded: 1,
        isRebuilt: false,
      })
      .returning({ id: series.id });
    await stored.db.insert(games).values({
      ...gameAt(on(1994, 6, 10), stored.pair, 'final'),
      season: '1993-94',
      phase: 'playoffs',
      seriesId: finals?.id,
      gameNumber: 1,
    });

    await expect(coveredFromSeason(stored.db, on(1994, 6, 10))).resolves.toBe('1993-94');
    await expect(coveredFromSeason(stored.db, on(1994, 7, 15))).resolves.toBeNull();
  });

  it('[CL-STA-30] [CL-STA-22] keeps the source’s first season, read without any line, while it has not ended, a later season’s row notwithstanding', async () => {
    const stored = await openDatabase();
    await storeSeason(stored, {
      season: '1993-94',
      read: READ_WITHOUT_LINES,
      at: on(1993, 11, 10),
    });
    // Its Finals are still to play, and the next season is met, its games not read yet.
    await stored.db.insert(games).values({
      ...gameAt(on(1994, 4, 20), stored.pair, 'scheduled'),
      season: '1993-94',
      phase: 'regular_season',
    });
    await stored.db.insert(seasons).values({ season: '1994-95', ...SOURCE });

    await expect(coveredFromSeason(stored.db, on(1994, 3, 15))).resolves.toBe('1993-94');
  });
});

describe('the warnings of a calendar-derived profile', () => {
  it('[CL-JOU-18] [CL-STA-24] notes on a former-team profile the first covered season, with which its team history starts', () => {
    expect(calendarWarnings(factsOf('former_team'))).toStrictEqual([
      { kind: 'team_history_from', season: '1993-94' },
    ]);
    expect(calendarWarnings({ ...factsOf('former_team'), firstCoveredSeason: null })).toStrictEqual(
      [],
    );
  });

  it('[CL-STA-24] [CL-STA-12] counts birthday games from the first covered season while his first game is unknown or earlier, not once it is in a covered season', () => {
    const counted = [{ kind: 'birthday_counted_from', season: '1993-94' }];

    expect(calendarWarnings(factsOf('birthday'))).toStrictEqual(counted);
    expect(calendarWarnings({ ...factsOf('birthday'), firstNbaSeason: '1992-93' })).toStrictEqual(
      counted,
    );
    expect(calendarWarnings({ ...factsOf('birthday'), firstNbaSeason: '1993-94' })).toStrictEqual(
      [],
    );
    expect(calendarWarnings({ ...factsOf('birthday'), firstNbaSeason: '2004-05' })).toStrictEqual(
      [],
    );
  });

  it('[CL-JOU-16] warns of a birthday not recorded on a birthday profile alone, and of nothing on another type', () => {
    expect(calendarWarnings({ ...factsOf('birthday'), birthdayMonth: null })).toStrictEqual([
      { kind: 'birthday_not_recorded' },
    ]);
    expect(calendarWarnings({ ...factsOf('former_team'), birthdayMonth: null })).toStrictEqual([
      { kind: 'team_history_from', season: '1993-94' },
    ]);
    expect(calendarWarnings(factsOf(null))).toStrictEqual([]);
  });
});
