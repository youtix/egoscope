import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, games, seasons, teams, teamSeasons } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, insertPlayer, setOwnerParam } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { RefetchSection } from './refetch-section';

import type { refetchFromStatus } from './refetch-actions';
import type { Database, DatabaseResult } from '@/lib/db';

const harness = vi.hoisted(() => ({
  getDb: vi.fn<() => Promise<DatabaseResult>>(),
  refetchFromStatus: vi.fn<typeof refetchFromStatus>(),
}));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('./refetch-actions'), () => ({ refetchFromStatus: harness.refetchFromStatus }));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const AT = toEpochMs(Date.UTC(2026, 10, 25, 10));
const CURRENT = '2026-27';
const EARLIER = '2025-26';
const STATS_SOURCE = 'sportsdataverse_espn' as const;
const REQUESTED = 'Refetch requested.';

/** Stores a team under its names of the current season, and gives its identifier. */
async function team(db: Database, location: string, name: string): Promise<number> {
  const abbreviation = name.slice(0, 3).toUpperCase();
  const [row] = await db.insert(teams).values({ abbreviation, name }).returning({ id: teams.id });
  const teamId = row?.id ?? 0;
  await db.insert(teamSeasons).values({ teamId, season: CURRENT, abbreviation, location, name });
  return teamId;
}

/** The texts of the options of the list `name`, in their order. */
const optionsOf = (name: string): readonly (string | null)[] =>
  within(screen.getByRole('combobox', { name }))
    .getAllByRole('option')
    .map((option) => option.textContent);

/** The WCAG 2.2 AA violations of `element`. */
async function violations(element: Element): Promise<readonly unknown[]> {
  const results = await axe.run(element, WCAG_22_AA);
  return results.violations;
}

describe('RefetchSection', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    harness.getDb.mockResolvedValue({ ok: true, db });
    // Fourteen hours ahead of New York: an evening game there is the next morning here.
    await setOwnerParam(db, 'display.timeZone', 'Asia/Tokyo');
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Stores two seasons, two recent games of a paused player's team, and an active player. */
  async function insertChoices(): Promise<void> {
    await db.insert(seasons).values(
      [EARLIER, CURRENT].map((season) => ({
        season,
        statsSource: STATS_SOURCE,
        phasesWithLines: ['regular_season' as const],
        coverageFetchedAt: new Date(AT),
      })),
    );
    const herons = await team(db, 'Harbor City', 'Herons');
    const comets = await team(db, 'Redstone', 'Comets');
    // Friday at 13:00 in New York, then Tuesday at 19:30 there, already Wednesday in Tokyo.
    const starts = [
      { gameDayOn: '2026-11-20', at: Date.UTC(2026, 10, 20, 13), home: comets, away: herons },
      { gameDayOn: '2026-11-24', at: Date.UTC(2026, 10, 25, 0, 30), home: herons, away: comets },
    ];
    await db.insert(games).values(
      starts.map(({ gameDayOn, at, home, away }) => ({
        statsSource: STATS_SOURCE,
        sourceGameRef: gameDayOn,
        season: CURRENT,
        phase: 'regular_season' as const,
        status: 'final' as const,
        scheduledStartAt: new Date(at),
        gameDayOn,
        homeTeamId: home,
        awayTeamId: away,
        homeScore: 101,
        awayScore: 99,
        lastFetchedAt: new Date(AT),
        scheduleChangedAt: new Date(AT),
      })),
    );
    await insertPlayer(db, {
      source: 'p01',
      overrides: { displayName: 'Orrin Tamsby', status: 'paused', currentTeamId: herons },
    });
    await insertPlayer(db, { source: 'p02', overrides: { displayName: 'Bram Heller' } });
  }

  it('[STA-44] [IHM-70] [CL-IHM-04] lists the recent games with their teams and start in the owner’s zone, the seasons and the players, a paused one included', async () => {
    await insertChoices();

    const { container } = render(await RefetchSection());

    expect(screen.getByRole('heading', { level: 2, name: 'Refetch statistics' })).toBeVisible();
    expect(optionsOf('Game')).toStrictEqual([
      'Choose a game',
      'Redstone Comets at Harbor City Herons, Wed 25 Nov 2026, 09:30 — Tuesday evening in the US',
      'Harbor City Herons at Redstone Comets, Fri 20 Nov 2026, 22:00',
    ]);
    expect(optionsOf('Season')).toStrictEqual(['Choose a season', CURRENT, EARLIER]);
    expect(optionsOf('Player')).toStrictEqual(['Choose a player', 'Bram Heller', 'Orrin Tamsby']);
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[STA-44] sends the player chosen, by identifier, to the action of the screen and shows its answer', async () => {
    const user = userEvent.setup();
    const player = await insertPlayer(db, { source: 'p01' });
    harness.refetchFromStatus.mockResolvedValue({ status: 'succeeded', message: REQUESTED });
    render(await RefetchSection());

    // The only scope with a choice is the one checked at first.
    await user.selectOptions(screen.getByRole('combobox', { name: 'Player' }), player.displayName);
    await user.click(screen.getByRole('button', { name: 'Refetch the statistics' }));

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(REQUESTED);
    });
    const sent = harness.refetchFromStatus.mock.calls.map(([, formData]) =>
      Object.fromEntries(formData),
    );
    expect(sent).toStrictEqual([{ scope: 'history', player: player.id }]);
  });

  it('[IHM-56] says why there is nothing to refetch and what fills the lists, with no form', async () => {
    const { container } = render(await RefetchSection());

    expect(screen.getByRole('heading', { level: 2, name: 'Refetch statistics' })).toBeVisible();
    expect(screen.getByRole('heading', { level: 3, name: 'Nothing to refetch yet' })).toBeVisible();
    expect(
      screen.getByText(
        'Games, seasons and players show here once the stats source is read for a followed player.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    await expect(violations(container)).resolves.toStrictEqual([]);
  });
});
