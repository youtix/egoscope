import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import {
  fetchProgress,
  firstCoveredSeason,
  gameLog,
  indicators,
  nextGame,
  seasonBaseline,
  seasonsOf,
  seasonSpans,
  team,
} from '@/lib/games';
import { err, ok } from '@/lib/result';
import { paramsInForce } from '@/lib/sensitivity';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertPlayer,
  insertUnmappedPlayer,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, gameDayStart, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';
import { assertNoBettingWords } from '@/lib/wording';

import { GamesBlock } from './games-block';

import type { Database, getDb } from '@/lib/db';
import type { FetchProgress, StoredGame } from '@/lib/games';
import type { NextGame, PlayerIndicators, SeasonBaseline, TeamGame } from '@/lib/stats-engine';

// The database that `getDb()` gives the block: each test serves one of its own.
const harness = vi.hoisted(() => ({ getDb: vi.fn<typeof getDb>() }));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
// The reads of `games`, each the real one unless a test gives the state it shows.
vi.mock(import('@/lib/games'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    fetchProgress: vi.fn(original.fetchProgress),
    firstCoveredSeason: vi.fn(original.firstCoveredSeason),
    gameLog: vi.fn(original.gameLog),
    indicators: vi.fn(original.indicators),
    nextGame: vi.fn(original.nextGame),
    seasonBaseline: vi.fn(original.seasonBaseline),
    seasonSpans: vi.fn(original.seasonSpans),
    seasonsOf: vi.fn(original.seasonsOf),
    team: vi.fn(original.team),
  };
});

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const NOT_FOUND = 'NEXT_HTTP_ERROR_FALLBACK;404';
// The page is read on 26 November 2026, at 10:00 in Paris.
const AT = toEpochMs(Date.UTC(2026, 10, 26, 9));
const UNKNOWN_PLAYER = '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b';
const SEASON = '2026-27';
const OPPONENT = { teamId: 12, name: 'Comets', location: 'Harbor City', abbreviation: 'HCC' };
// CA-STA-08: 19:30 US Eastern time on 14 March 2025, already summer time there (UTC-4).
const MARCH_GAME_AT = toEpochMs(Date.UTC(2025, 2, 14, 23, 30));
const SPANS = [
  { season: '2024-25', firstGameOn: '2024-10-22', lastGameOn: '2025-06-22' },
  { season: SEASON, firstGameOn: '2026-10-20', lastGameOn: null },
] as const;
const BASELINE_DEFINITION =
  "The mean and standard deviation of the player's performance index over the season.";
const NO_STATISTICS_REASON =
  'His box scores are not read from the stats source yet: they come with the next statistics update, or ask for a refetch below.';
const MAPPING_REASON =
  'No statistics are shown until his stats-source mapping is established: confirm it from the to-do list.';
// The estimated end of a long fetch: 23:30 UTC on 28 November 2026, 00:30 on 29 November in Paris.
const ESTIMATED_END_AT = toEpochMs(Date.UTC(2026, 10, 28, 23, 30));
const CAREER_FETCH: FetchProgress = {
  seasonsRead: 9,
  seasonsTotal: 14,
  isFinished: false,
  estimatedEndAt: ESTIMATED_END_AT,
};
// The words of a cause of absence, which the block never writes (JOU-21).
const CAUSE_WORDS = /injur|suspen|personal|illness|cause/iu;

/** A database of the test's own, which the block reaches through `getDb()`. */
async function servedDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  return database.db;
}

/** His next game, an away regular-season game against the Comets, the game of CA-STA-08. */
function upcoming(): NextGame {
  return {
    kind: 'game',
    gameId: 501,
    scheduledStartAt: MARCH_GAME_AT,
    isStartTimeTbd: false,
    gameDayOn: '2025-03-14',
    phase: 'regular_season',
    opponentTeamId: OPPONENT.teamId,
    venue: 'away',
    lastGamePlayedOn: '2025-03-12',
  };
}

/** His indicators of 2026-27: 14 games played, 31.46 minutes, his last game on 4 November, 5 missed since. */
function stored(overrides: Partial<PlayerIndicators> = {}): PlayerIndicators {
  return {
    indicatorSeason: SEASON,
    gamesPlayedThisSeason: 14,
    averageMinutesThisSeason: 31.46,
    lastGamePlayedId: 77,
    lastGamePlayedOn: '2026-11-04',
    consecutiveTeamGamesMissed: 5,
    ...overrides,
  };
}

/** One of his team games of 2026-27, final and of the regular season unless told otherwise. */
function teamGame(
  id: number,
  day: string,
  overrides: Partial<StoredGame> = {},
): TeamGame<StoredGame> {
  const scheduledStartAt = toEpochMs(gameDayStart(toIsoDate(day)) + 23 * 60 * 60 * 1000);
  return {
    teamId: 3,
    participation: 'played',
    minutes: 30,
    game: {
      id,
      phase: 'regular_season',
      status: 'final',
      homeTeamId: 3,
      awayTeamId: OPPONENT.teamId,
      finalScore: { home: 101, away: 99 },
      scheduledStartAt,
      consolidatedAt: null,
      homeLinesPublished: true,
      awayLinesPublished: true,
      isStartTimeTbd: false,
      gameDayOn: day,
      season: SEASON,
      overtimeCount: 0,
      scheduleChangedAt: scheduledStartAt,
      ...overrides,
    },
  };
}

const FINAL_BASELINE: SeasonBaseline = {
  gameCount: 14,
  isPartial: true,
  status: 'final',
  mean: 0.4512,
  standardDeviation: 0.12,
};

/** The followed player whose page shows the block, with the indicators, games and baselines given. */
async function followed(
  db: Database,
  {
    indicatorsRead = stored(),
    games = [],
    baselines = [FINAL_BASELINE],
  }: Readonly<{
    indicatorsRead?: PlayerIndicators | null;
    games?: readonly TeamGame<StoredGame>[];
    baselines?: readonly SeasonBaseline[];
  }> = {},
) {
  const player = await insertPlayer(db);
  vi.mocked(nextGame).mockResolvedValueOnce(ok(upcoming()));
  vi.mocked(indicators).mockResolvedValueOnce(indicatorsRead);
  vi.mocked(seasonSpans).mockResolvedValue(SPANS);
  vi.mocked(gameLog).mockResolvedValueOnce(games);
  for (const baseline of baselines) {
    vi.mocked(seasonBaseline).mockResolvedValueOnce(baseline);
  }
  return player;
}

/** The block of `playerId`, rendered as the page renders it. */
async function block(playerId: string) {
  return render(await GamesBlock({ playerId }));
}

/** Every fact that the block shows, in its order: each term with its written value. */
function facts(): readonly (readonly [string | null, string | null | undefined])[] {
  const definitions = screen.getAllByRole('definition');
  // A term that opens its definition is named by its button, its definition aside.
  return screen
    .getAllByRole('term')
    .map(
      (term, index) =>
        [
          within(term).queryByRole('button')?.textContent ?? term.textContent,
          definitions[index]?.textContent,
        ] as const,
    );
}

/** The headings of the block, in their order: each level with its text. */
function headings(): readonly string[] {
  return screen
    .getAllByRole('heading')
    .map((heading) => `${heading.tagName} ${heading.textContent}`);
}

/** How many definition lists `root` holds, an empty one included. */
function listCount(root: Element): number {
  return root.querySelectorAll('dl').length;
}

/** The value beside the term `name`, the first that the block shows. */
function valueOf(name: string): string | null | undefined {
  return facts().find(([term]) => term === name)?.[1];
}

/** The options of the list `name`: each value with its text. */
function optionsOf(name: string): readonly (readonly [string | null, string | null])[] {
  const options = within(screen.getByRole('combobox', { name })).getAllByRole('option');
  return options.map((option) => [option.getAttribute('value'), option.textContent] as const);
}

/**
 * The calls of `mock`, the test's database written "db", so that a failing assertion prints
 * the arguments that matter and never the whole database.
 */
function callsOf(
  mock: Readonly<{ mock: Readonly<{ calls: readonly (readonly unknown[])[] }> }>,
  db: Database,
): readonly (readonly unknown[])[] {
  return mock.mock.calls.map((call) => call.map((argument) => (argument === db ? 'db' : argument)));
}

/** The WCAG 2.2 AA violations of `element`. */
async function violations(element: Element): Promise<readonly unknown[]> {
  const results = await axe.run(element, WCAG_22_AA);
  return results.violations;
}

describe('GamesBlock', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    // Each read of `games` is the real one again, with no answer or call left by a test.
    vi.resetAllMocks();
  });

  it('[CA-STA-08] [STA-30] shows a 19:30 Eastern game of 14 March 2025 at 00:30 on 15 March in Paris, Friday evening in the US', async () => {
    const db = await servedDatabase();
    const player = await followed(db);
    vi.mocked(team).mockResolvedValueOnce(OPPONENT);

    const { container } = await block(player.id);

    expect(facts().slice(0, 4)).toStrictEqual([
      ['Next game', 'Saturday 15 March 2025, 00:30 Paris time — Friday evening in the US'],
      ['Opponent', 'Harbor City Comets'],
      ['Home or away', 'Away'],
      ['Phase', 'Regular season'],
    ]);
    expect(callsOf(vi.mocked(team), db)).toContainEqual(['db', OPPONENT.teamId, '2024-25']);
    // Asked at the instant of the page.
    expect(callsOf(vi.mocked(nextGame), db)).toStrictEqual([['db', player.id, AT]]);
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[STA-30] writes his next game, the end of a long fetch and the games to refetch in the zone of the setting', async () => {
    const db = await servedDatabase();
    const player = await followed(db, { games: [teamGame(80, '2026-11-02')] });
    vi.mocked(fetchProgress).mockResolvedValueOnce(ok(CAREER_FETCH));
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');

    await block(player.id);

    expect(valueOf('Next game')).toBe('Friday 14 March 2025, 19:30 New York time');
    expect(valueOf('Estimated end')).toBe('Sat 28 Nov 2026');
    expect(optionsOf('Game')).toStrictEqual([
      ['80', 'Monday 2 November 2026, 23:00 New York time'],
    ]);
  });

  it('[STA-26] writes the opponent as unknown while the season of the game day is not read', async () => {
    const db = await servedDatabase();
    const player = await followed(db);
    vi.mocked(seasonSpans).mockResolvedValue([]);

    await block(player.id);

    expect(valueOf('Opponent')).toBe('Unknown');
    expect(callsOf(vi.mocked(team), db)).toStrictEqual([]);
  });

  it('[CA-STA-16] [JOU-21] [JOU-02] [STA-46] shows his games and minutes of the season, five games missed in a row and his last game, never a cause', async () => {
    const db = await servedDatabase();
    const player = await followed(db);

    const { container } = await block(player.id);

    expect(facts().slice(4, 9)).toStrictEqual([
      ['Season', SEASON],
      ['Games played', '14'],
      ['Minutes per game', '31.5'],
      ['Last game played', 'Wed 4 Nov 2026'],
      ['Consecutive games missed', '5'],
    ]);
    expect(container).not.toHaveTextContent(CAUSE_WORDS);
    assertNoBettingWords(container.textContent);
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[IHM-56] says why no statistics show before his first are stored, and offers the refetch', async () => {
    const db = await servedDatabase();
    const player = await followed(db, { indicatorsRead: null, baselines: [] });

    const { container } = await block(player.id);

    expect(screen.getByText(NO_STATISTICS_REASON)).toBeInTheDocument();
    // His next game alone: no indicator and no baseline.
    expect(facts().map(([term]) => term)).toStrictEqual([
      'Next game',
      'Opponent',
      'Home or away',
      'Phase',
    ]);
    // No heading stands over a baseline that does not show.
    expect(headings()).toStrictEqual(['H2 Statistics', 'H3 No statistics yet', 'H3 Refetch']);
    expect(screen.getByRole('button', { name: 'Refetch the statistics' })).toBeEnabled();
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[IHM-22] [STA-16] [STA-24] [IHM-15] shows the regular-season baseline of his season: games, mean, deviation and a partial status', async () => {
    const db = await servedDatabase();
    const player = await followed(db);
    const user = userEvent.setup();
    await setOwnerParam(db, 'games.minBaselineGames', 12);

    const { container } = await block(player.id);

    expect(facts().slice(9)).toStrictEqual([
      ['Baseline', 'Regular season14 games'],
      ['Mean', '0.451'],
      ['SD', '0.120'],
      ['Status', 'Finalpartial'],
    ]);
    expect(callsOf(vi.mocked(seasonBaseline), db)).toStrictEqual([
      [
        'db',
        { playerId: player.id, season: SEASON, phase: { regularSeasonAt: AT } },
        await paramsInForce(db),
      ],
    ]);
    await user.click(screen.getByRole('button', { name: 'Season baseline' }));
    expect(await screen.findByText(BASELINE_DEFINITION)).toBeInTheDocument();
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[STA-18] [CL-STA-02] shows beside it the postseason baseline of his team while it plays a postseason that season', async () => {
    const db = await servedDatabase();
    const playIn = teamGame(89, '2027-04-14', { phase: 'play_in' });
    const playoff = teamGame(90, '2027-04-20', { phase: 'playoffs' });
    const player = await followed(db, {
      // The team of the last of its postseason games, whatever the team of an earlier one.
      games: [teamGame(80, '2026-11-02'), { ...playIn, teamId: 5 }, { ...playoff, teamId: 7 }],
      baselines: [
        FINAL_BASELINE,
        { gameCount: 1, isPartial: false, status: 'building', mean: 0.2, standardDeviation: null },
      ],
    });

    const { container } = await block(player.id);

    // The building baseline has a mean but no deviation yet: neither shows, its status does.
    expect(facts().slice(9)).toStrictEqual([
      ['Baseline', 'Regular season14 games'],
      ['Mean', '0.451'],
      ['SD', '0.120'],
      ['Status', 'Finalpartial'],
      ['Baseline', 'Postseason1 game'],
      ['Status', 'Being built'],
    ]);
    expect(callsOf(vi.mocked(seasonBaseline), db).at(-1)).toStrictEqual([
      'db',
      { playerId: player.id, season: SEASON, phase: { postseasonTeamId: 7 } },
      expect.any(Object),
    ]);
    // The first label of the baseline status opens its definition, the second is plain.
    expect(screen.getAllByRole('button', { name: 'Status' })).toHaveLength(1);
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[STA-18] [CL-STA-02] shows the postseason baseline of a team whose only postseason game is a play-in game', async () => {
    const db = await servedDatabase();
    const playIn = teamGame(89, '2027-04-14', { phase: 'play_in' });
    const player = await followed(db, {
      games: [teamGame(80, '2026-11-02'), { ...playIn, teamId: 7 }],
      baselines: [FINAL_BASELINE, FINAL_BASELINE],
    });

    await block(player.id);

    expect(callsOf(vi.mocked(seasonBaseline), db).map(([, query]) => query)).toStrictEqual([
      { playerId: player.id, season: SEASON, phase: { regularSeasonAt: AT } },
      { playerId: player.id, season: SEASON, phase: { postseasonTeamId: 7 } },
    ]);
  });

  it('[STA-41] shows the progress of a long fetch of his career, "9 of 14 seasons", and its estimated end', async () => {
    const db = await servedDatabase();
    const player = await followed(db);
    vi.mocked(fetchProgress).mockResolvedValueOnce(ok(CAREER_FETCH));

    const { container } = await block(player.id);

    expect(valueOf('Career fetch')).toBe('9 of 14 seasons');
    expect(valueOf('Estimated end')).toBe('Sun 29 Nov 2026');
    expect(callsOf(vi.mocked(fetchProgress), db)).toContainEqual(['db', player.id]);
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[STA-41] shows no progress once his career is read', async () => {
    const db = await servedDatabase();
    const player = await followed(db);
    vi.mocked(fetchProgress).mockResolvedValueOnce(
      ok({ seasonsRead: 14, seasonsTotal: 14, isFinished: true, estimatedEndAt: null }),
    );

    const { container } = await block(player.id);

    expect(screen.queryByText('Career fetch')).not.toBeInTheDocument();
    // His next game, his indicators and one baseline: no empty list where the progress was.
    expect(listCount(container)).toBe(3);
  });

  it('[STA-41] shows no progress while the stats source is not configured', async () => {
    const db = await servedDatabase();
    const player = await followed(db);
    vi.mocked(fetchProgress).mockResolvedValueOnce(err({ kind: 'not_configured' }));

    await block(player.id);

    expect(screen.queryByText('Career fetch')).not.toBeInTheDocument();
    expect(valueOf('Games played')).toBe('14');
  });

  it('[STA-44] [CL-STA-33] offers his seasons and the final games of the season that his indicators name, the latest first', async () => {
    const db = await servedDatabase();
    const player = await followed(db, {
      games: [
        teamGame(80, '2026-11-02'),
        teamGame(81, '2026-11-05', { status: 'scheduled', finalScore: null }),
        teamGame(82, '2026-11-07', { isStartTimeTbd: true }),
        teamGame(83, '2026-11-09', { status: 'postponed', finalScore: null }),
        teamGame(84, '2026-11-11', { status: 'in_progress', finalScore: null }),
      ],
    });
    vi.mocked(firstCoveredSeason).mockReturnValueOnce(ok('1993-94'));
    vi.mocked(seasonsOf).mockResolvedValueOnce([
      { season: '2025-26', coverage: 'covered' },
      { season: SEASON, coverage: 'covered' },
    ]);

    await block(player.id);

    expect(callsOf(vi.mocked(gameLog), db)).toContainEqual([
      'db',
      player.id,
      gameDayStart(toIsoDate('2026-10-20')) - 1,
    ]);
    expect(callsOf(vi.mocked(seasonsOf), db)).toContainEqual([
      'db',
      player.id,
      {
        at: AT,
        firstCoveredSeason: '1993-94',
      },
    ]);
    expect(optionsOf('Season')).toStrictEqual([
      [SEASON, SEASON],
      ['2025-26', '2025-26'],
    ]);
    expect(optionsOf('Game')).toStrictEqual([
      ['82', 'Saturday 7 November 2026, time TBD'],
      ['80', 'Tuesday 3 November 2026, 05:00 Paris time — Monday evening in the US'],
    ]);
  });

  it('[STA-41] offers no season while the stats source is not configured', async () => {
    const db = await servedDatabase();
    const player = await followed(db, { games: [teamGame(80, '2026-11-02')] });
    vi.mocked(firstCoveredSeason).mockReturnValueOnce(err({ kind: 'not_configured' }));

    await block(player.id);

    expect(callsOf(vi.mocked(seasonsOf), db)).toStrictEqual([]);
    expect(screen.queryByRole('combobox', { name: 'Season' })).not.toBeInTheDocument();
    expect(optionsOf('Game').map(([value]) => value)).toStrictEqual(['80']);
  });

  it('[CL-STA-33] offers no game of another season that his team log reads after the start of his season', async () => {
    const db = await servedDatabase();
    const player = await followed(db, {
      games: [teamGame(80, '2026-11-02'), teamGame(95, '2027-10-19', { season: '2027-28' })],
    });

    await block(player.id);

    expect(optionsOf('Game').map(([value]) => value)).toStrictEqual(['80']);
  });

  it('[CL-STA-33] reads no game while the season of his indicators has no span', async () => {
    const db = await servedDatabase();
    const player = await followed(db);
    vi.mocked(seasonSpans).mockResolvedValue([
      { season: '2025-26', firstGameOn: '2025-10-21', lastGameOn: '2026-06-19' },
    ]);

    await block(player.id);

    expect(callsOf(vi.mocked(gameLog), db)).toStrictEqual([]);
    expect(screen.queryByRole('combobox', { name: 'Game' })).not.toBeInTheDocument();
  });

  it('[JOU-25] [STA-46] says in one line why no statistics show while his mapping is to establish', async () => {
    const db = await servedDatabase();
    const player = await insertUnmappedPlayer(db, { displayName: 'Torvald Quill' });
    vi.mocked(nextGame).mockResolvedValueOnce(
      ok({ kind: 'no_game_scheduled', reason: 'player_without_team' }),
    );

    const { container } = await block(player.id);

    expect(screen.getByText('Mapping to establish')).toBeInTheDocument();
    expect(screen.getByText(MAPPING_REASON)).toBeInTheDocument();
    // His next game alone: no indicator, no baseline and no refetch.
    expect(facts()).toStrictEqual([['Next game', 'No game scheduledPlayer without a team']]);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[STA-46] shows his statistics, and no mapping line, once his mapping is established', async () => {
    const db = await servedDatabase();
    await insertUnmappedPlayer(db, { displayName: 'Torvald Quill' });
    const player = await followed(db);

    await block(player.id);

    expect(screen.queryByText('Mapping to establish')).not.toBeInTheDocument();
    expect(valueOf('Games played')).toBe('14');
  });

  it('[STA-48] names the seasons whose schedule is not read, and still reads his statistics', async () => {
    const db = await servedDatabase();
    const player = await insertPlayer(db);
    vi.mocked(nextGame).mockResolvedValueOnce(
      err({ kind: 'schedule_not_read', candidates: ['2025-26', SEASON] }),
    );

    await block(player.id);

    expect(facts()).toStrictEqual([
      [
        'Next game',
        'Not known yet: the schedule of 2025-26 or 2026-27 is not read from the stats source.',
      ],
    ]);
    expect(
      screen.getByRole('heading', { name: 'No statistics yet', level: 3 }),
    ).toBeInTheDocument();
  });

  it('[CL-IHM-19] shows the one generic page for an identifier that matches no player', async () => {
    await servedDatabase();

    await expect(GamesBlock({ playerId: UNKNOWN_PLAYER })).rejects.toThrow(NOT_FOUND);
  });

  it('[CL-IHM-19] renders nothing, and reads nothing, for a malformed identifier', async () => {
    await expect(GamesBlock({ playerId: 'not-a-player' })).resolves.toBeNull();
    expect(harness.getDb).not.toHaveBeenCalled();
  });

  it('[IHM-22] says in words that his statistics cannot be read when the database fails', async () => {
    harness.getDb.mockResolvedValueOnce({ ok: false, error: { kind: 'database-not-configured' } });

    const { container } = await block(UNKNOWN_PLAYER);

    expect(screen.getByRole('alert')).toHaveTextContent(
      'The app cannot read his statistics right now: try again in a few minutes.',
    );
    await expect(violations(container)).resolves.toStrictEqual([]);
  });
});
