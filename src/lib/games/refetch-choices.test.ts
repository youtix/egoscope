import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, followedPlayers, games, seasons, teams, teamSeasons } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, insertPlayer, insertUnmappedPlayer } from '@/lib/testing';
import { gameDayStart, toEpochMs, toIsoDate } from '@/lib/time';

import { refetchChoices } from './refetch-choices';

import type { Database } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

// 26 November 2026, 02:00 UTC, is still 25 November in the United States.
const AT = toEpochMs(Date.UTC(2026, 10, 26, 2));
// 15 August 2026: 2025-26 is over and 2026-27 has not begun.
const BETWEEN_SEASONS = toEpochMs(Date.UTC(2026, 7, 15, 16));
const CURRENT = '2026-27';
const STATS_SOURCE = 'sportsdataverse_espn';
const TIP_OFF_MS = 19 * 3_600_000;
const READ_AT = new Date(AT);
const HERONS = { location: 'Harbor City', name: 'Herons' };
const LYNX = { location: 'Pine Valley', name: 'Lynx' };
const COMETS = { location: 'Redstone', name: 'Comets' };
const OTTERS = { location: 'Lakeport', name: 'Otters' };

/** The start of a game of `day`, at 19:00 US Eastern time. */
const tipOff = (day: string): EpochMs => toEpochMs(gameDayStart(toIsoDate(day)) + TIP_OFF_MS);

describe('refetchChoices', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let herons: number;
  let lynx: number;
  let comets: number;
  let otters: number;

  /** Stores a season, its games read and holding box scores unless told otherwise. */
  const season = async (
    name: string,
    overrides: Partial<typeof seasons.$inferInsert> = {},
  ): Promise<void> => {
    await db.insert(seasons).values({
      season: name,
      statsSource: STATS_SOURCE,
      phasesWithLines: ['regular_season'],
      coverageFetchedAt: READ_AT,
      ...overrides,
    });
  };
  /** Stores a team under its names of 2026-27, and other names in 2025-26. */
  const team = async (names: Readonly<{ location: string; name: string }>): Promise<number> => {
    const abbreviation = names.name.slice(0, 3).toUpperCase();
    const [row] = await db
      .insert(teams)
      .values({ abbreviation, name: names.name })
      .returning({ id: teams.id });
    const teamId = row?.id ?? 0;
    await db.insert(teamSeasons).values([
      { teamId, season: '2025-26', abbreviation, location: 'Seaport', name: 'Gulls' },
      { teamId, season: CURRENT, abbreviation, ...names },
    ]);
    return teamId;
  };
  /** A game to store: its US day, its two teams, and what differs from a final game of 2026-27. */
  type StoredGame = Readonly<{ day: string; home: number; away: number }> &
    Partial<Pick<typeof games.$inferInsert, 'season' | 'status' | 'isStartTimeTbd'>>;
  const game = async ({ day, home, away, ...overrides }: StoredGame): Promise<number> => {
    const [row] = await db
      .insert(games)
      .values({
        statsSource: STATS_SOURCE,
        sourceGameRef: `${day}:${String(home)}`,
        season: CURRENT,
        phase: 'regular_season',
        status: 'final',
        scheduledStartAt: new Date(tipOff(day)),
        gameDayOn: day,
        homeTeamId: home,
        awayTeamId: away,
        homeScore: 101,
        awayScore: 99,
        lastFetchedAt: READ_AT,
        scheduleChangedAt: READ_AT,
        ...overrides,
      })
      .returning({ id: games.id });
    return row?.id ?? 0;
  };
  /** The first game of three seasons, as each season opens its span. */
  const openings = async (): Promise<void> => {
    for (const [name, day] of [
      ['2024-25', '2024-10-22'],
      ['2025-26', '2025-10-21'],
      [CURRENT, '2026-10-20'],
    ] as const) {
      await game({ day, home: comets, away: otters, season: name });
    }
  };

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    await season('2024-25');
    await season('2025-26');
    await season(CURRENT);
    herons = await team(HERONS);
    lynx = await team(LYNX);
    comets = await team(COMETS);
    otters = await team(OTTERS);
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[STA-44] [CL-STA-36] offers the final games of the last 14 US days of the followed teams at level 3, the latest first and each once', async () => {
    await insertPlayer(db, { source: 'p01', overrides: { currentTeamId: herons } });
    await insertPlayer(db, { source: 'p02', overrides: { currentTeamId: lynx } });
    // 15 US days before 25 November, then 14.
    await game({ day: '2026-11-10', home: herons, away: comets });
    const oldest = await game({ day: '2026-11-11', home: comets, away: herons });
    const latest = await game({ day: '2026-11-24', home: lynx, away: comets });
    const ofBoth = await game({
      day: '2026-11-20',
      home: herons,
      away: lynx,
      isStartTimeTbd: true,
    });

    const choices = await refetchChoices(db, AT);

    expect(choices.games).toStrictEqual([
      {
        id: latest,
        scheduledStartAt: tipOff('2026-11-24'),
        isStartTimeTbd: false,
        homeTeam: LYNX,
        awayTeam: COMETS,
        priority: 3,
      },
      {
        id: ofBoth,
        scheduledStartAt: tipOff('2026-11-20'),
        isStartTimeTbd: true,
        homeTeam: HERONS,
        awayTeam: LYNX,
        priority: 3,
      },
      {
        id: oldest,
        scheduledStartAt: tipOff('2026-11-11'),
        isStartTimeTbd: false,
        homeTeam: COMETS,
        awayTeam: HERONS,
        priority: 3,
      },
    ]);
  });

  it('[STA-44] offers no game that is not final, that no followed team played, or of a player whose mapping is to establish', async () => {
    await insertPlayer(db, { source: 'p01', overrides: { currentTeamId: herons } });
    const unmapped = await insertUnmappedPlayer(db, { displayName: 'Orrin Tamsby' });
    await db
      .update(followedPlayers)
      .set({ currentTeamId: otters })
      .where(eq(followedPlayers.id, unmapped.id));
    await game({ day: '2026-11-20', home: herons, away: comets, status: 'scheduled' });
    await game({ day: '2026-11-21', home: herons, away: comets, status: 'postponed' });
    await game({ day: '2026-11-22', home: herons, away: comets, status: 'canceled' });
    await game({ day: '2026-11-23', home: comets, away: lynx });
    await game({ day: '2026-11-24', home: otters, away: comets });

    const choices = await refetchChoices(db, AT);

    expect(choices.games).toStrictEqual([]);
  });

  it('[STA-44] keeps the recent games and the history of a paused and a withdrawn player, the players by normalized name then identifier at level 5', async () => {
    const paused = await insertPlayer(db, {
      source: 'p01',
      overrides: { displayName: 'ansel Varga', status: 'paused', currentTeamId: herons },
    });
    const withdrawn = await insertPlayer(db, {
      source: 'p08',
      overrides: { displayName: 'Bram Heller', status: 'withdrawn', currentTeamId: lynx },
    });
    const secondNamesake = await insertPlayer(db, { source: 'p03' });
    const firstNamesake = await insertPlayer(db, { source: 'p02' });
    await insertUnmappedPlayer(db, { displayName: 'Orrin Tamsby' });
    const ofPaused = await game({ day: '2026-11-20', home: herons, away: comets });
    const ofWithdrawn = await game({ day: '2026-11-21', home: lynx, away: comets });

    const choices = await refetchChoices(db, AT);

    expect(choices.players).toStrictEqual([
      { id: paused.id, displayName: 'ansel Varga', priority: 5 },
      { id: withdrawn.id, displayName: 'Bram Heller', priority: 5 },
      { id: firstNamesake.id, displayName: 'Dario Castell', priority: 5 },
      { id: secondNamesake.id, displayName: 'Dario Castell', priority: 5 },
    ]);
    expect(choices.games.map(({ id }) => id)).toStrictEqual([ofWithdrawn, ofPaused]);
  });

  it('[STA-44] [CL-STA-36] offers the covered seasons, the latest first, the season in progress at level 3 and an earlier one at level 5', async () => {
    await openings();
    // Ended without a box score, so not covered; and one whose games are not read yet.
    await season('2023-24', { phasesWithLines: [] });
    await game({ day: '2023-10-24', home: comets, away: otters, season: '2023-24' });
    await season('2022-23', { coverageFetchedAt: null });

    const choices = await refetchChoices(db, AT);

    expect(choices.seasons).toStrictEqual([
      { season: CURRENT, priority: 3 },
      { season: '2025-26', priority: 5 },
      { season: '2024-25', priority: 5 },
    ]);
  });

  it('[STA-44] [CL-STA-36] offers, between seasons, the season that ended last and the next one at level 3', async () => {
    await openings();

    const choices = await refetchChoices(db, BETWEEN_SEASONS);

    expect(choices.seasons).toStrictEqual([
      { season: CURRENT, priority: 3 },
      { season: '2025-26', priority: 3 },
      { season: '2024-25', priority: 5 },
    ]);
  });

  it('[STA-44] [CL-STA-28] takes the later stored candidate for the current season while no span tells it', async () => {
    // A day of March 2028 may belong to 2027-28 or to 2028-29, and no game of either is stored:
    // first the earlier season alone is stored, then both are.
    const inMarch2028 = toEpochMs(Date.UTC(2028, 2, 15, 16));
    await season('2027-28');
    const stored = await refetchChoices(db, inMarch2028);
    await season('2028-29');
    const bothStored = await refetchChoices(db, inMarch2028);
    // Neither candidate of a day of March 2031 is stored: every season is an earlier one.
    const later = await refetchChoices(db, toEpochMs(Date.UTC(2031, 2, 15, 16)));

    expect(stored.seasons).toStrictEqual([
      { season: '2027-28', priority: 3 },
      { season: CURRENT, priority: 5 },
      { season: '2025-26', priority: 5 },
      { season: '2024-25', priority: 5 },
    ]);
    expect(bothStored.seasons).toStrictEqual([
      { season: '2028-29', priority: 3 },
      { season: '2027-28', priority: 5 },
      { season: CURRENT, priority: 5 },
      { season: '2025-26', priority: 5 },
      { season: '2024-25', priority: 5 },
    ]);
    expect(later.seasons.map(({ priority }) => priority)).toStrictEqual([5, 5, 5, 5, 5]);
  });

  it('[STA-44] offers no season while the stats source is not configured, and keeps the games and the players', async () => {
    const player = await insertPlayer(db, { source: 'p01', overrides: { currentTeamId: herons } });
    const recent = await game({ day: '2026-11-20', home: herons, away: comets });
    vi.resetModules();
    vi.stubEnv('LOG_LEVEL', 'INFO');
    const unconfigured = await import('./refetch-choices');

    const choices = await unconfigured.refetchChoices(db, AT);

    expect(choices.seasons).toStrictEqual([]);
    expect(choices.games.map(({ id }) => id)).toStrictEqual([recent]);
    expect(choices.players.map(({ id }) => id)).toStrictEqual([player.id]);
  });
});
