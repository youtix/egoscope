import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { toEpochMs, toIsoDate } from '@/lib/time';

import { PlayersList } from './players-list';

import type { PlayerLine, PlayersPage } from './queries';
import type { NextGame } from '@/lib/stats-engine';

// The filter reads its address, which the router gives a page; these tests render
// the filter outside the router, on an address without parameters.
vi.mock(import('next/navigation'), async (importOriginal) => {
  const navigation = await importOriginal();
  return { ...navigation, useSearchParams: () => new navigation.ReadonlyURLSearchParams() };
});

const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const ZONE = 'Europe/Paris';
// 17 November 2026 at 23:30 UTC: already the 18th in Paris.
const IMPORTED_AT = toEpochMs(Date.UTC(2026, 10, 17, 23, 30));
// Tuesday 17 November 2026 at 19:30 in New York, 01:30 on Wednesday the 18th in Paris.
const TIP_OFF = toEpochMs(Date.UTC(2026, 10, 18, 0, 30));
const BACKTEST_DEFINITION =
  "The search for all of a player's past events, followed by the measure of his performance in the games concerned.";
const FOLLOWED_PLAYER_DEFINITION = 'An NBA player you put on the follow list.';
const NO_PLAYER_REASON =
  'You follow no player yet, so there is nothing to measure. Choose NBA players with talent and large, regular playing time, whom the English and French press cover widely.';
const NO_MATCH_REASON =
  'No player has this status or matches this search. Choose another status or change the search.';

// Ansel's next game, on the evening of Tuesday 17 November in the US.
const NEXT_GAME: NextGame = {
  kind: 'game',
  gameId: 41,
  scheduledStartAt: TIP_OFF,
  isStartTimeTbd: false,
  gameDayOn: toIsoDate('2026-11-17'),
  phase: 'regular_season',
  opponentTeamId: 2,
  venue: 'home',
  lastGamePlayedOn: null,
};

// Invented players, each in another situation.
const ANSEL: PlayerLine = {
  id: '0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9f01',
  displayName: 'Ansel Varga',
  team: { teamId: 1, name: 'Herons', location: 'Harbor City', abbreviation: 'HCH' },
  status: 'active',
  backtest: { status: 'imported', importedAt: IMPORTED_AT },
  validCaseCount: 9,
  nextGame: NEXT_GAME,
};
const CORWIN: PlayerLine = {
  ...ANSEL,
  id: '0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9f04',
  displayName: 'Corwin Ashgrove',
  team: null,
  backtest: { status: 'never_requested' },
  validCaseCount: 0,
  nextGame: { kind: 'no_game_scheduled', reason: 'player_without_team' },
};
const SOREN: PlayerLine = {
  ...ANSEL,
  id: '0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9f09',
  displayName: 'Soren Vail',
  backtest: { status: 'request_to_do' },
  validCaseCount: 1,
  nextGame: { kind: 'no_game_scheduled', reason: 'offseason' },
};
const DARIO: PlayerLine = {
  ...SOREN,
  id: '0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9f02',
  displayName: 'Dario Castell',
  backtest: { status: 'supplementary_request_to_do' },
  nextGame: { kind: 'no_game_scheduled', reason: 'team_eliminated' },
};
const ILIAS: PlayerLine = {
  ...SOREN,
  id: '0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9f05',
  displayName: 'Ilias Brenner',
  backtest: { status: 'full_redo_to_do' },
  nextGame: { kind: 'no_game_scheduled', reason: 'schedule_not_published' },
};
const TEODOR: PlayerLine = {
  ...SOREN,
  id: '0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9f06',
  displayName: 'Teodor Quill',
  status: 'paused',
  nextGame: null,
};

// The same game as Ansel's, whose time is to be determined: its US day is the 17th.
const MILO: PlayerLine = {
  ...ANSEL,
  id: '0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9f07',
  displayName: 'Milo Thorne',
  nextGame: { ...NEXT_GAME, isStartTimeTbd: true },
};

/** A page of the list: the active players, no search, the first page, unless told otherwise. */
function pageOf(overrides: Partial<PlayersPage> = {}): PlayersPage {
  return {
    query: { status: 'active', search: '', page: 1 },
    players: [ANSEL, CORWIN],
    hasNextPage: false,
    hasFollowedPlayers: true,
    zone: ZONE,
    ...overrides,
  };
}

/** The item of the player named `name`, and the values of its facts in their order. */
function factsOf(name: string): readonly (string | null)[] {
  const item = screen
    .getAllByRole('listitem')
    .find((candidate) => within(candidate).queryByRole('link', { name }) !== null);
  if (item === undefined) {
    throw new Error(`no item for ${name}`);
  }
  return within(item)
    .getAllByRole('definition')
    .map((fact) => fact.textContent);
}

/** The list of the paused players whose name matches "Var", and its search form. */
function pausedSearchForm(): HTMLElement {
  render(
    <PlayersList
      page={pageOf({ query: { status: 'paused', search: 'Var', page: 1 }, players: [TEODOR] })}
    />,
  );
  return screen.getByRole('search', { name: 'Players' });
}

describe('PlayersList', () => {
  it('[JOU-28] [IHM-21] [IHM-17] shows each player’s team, status, backtest status, valid cases and next game, his name opening his page', () => {
    render(<PlayersList page={pageOf()} />);

    expect(screen.getByRole('link', { name: 'Ansel Varga' })).toHaveAttribute(
      'href',
      '/players/0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9f01',
    );
    expect(
      within(screen.getAllByRole('listitem')[1] ?? document.body)
        .getAllByRole('term')
        .map((term) => term.textContent),
    ).toStrictEqual(['Current team', 'Status', 'Backtest', 'Valid case', 'Next game']);
    expect(factsOf('Ansel Varga')).toStrictEqual([
      'Harbor City Herons',
      'Active',
      'Imported on Wed 18 Nov 2026',
      '9',
      'Wed 18 Nov 2026, 01:30 — Tuesday evening in the US',
    ]);
    expect(factsOf('Corwin Ashgrove')).toStrictEqual([
      'Without team',
      'Active',
      'Never requested',
      '0',
      'No game scheduledPlayer without a team',
    ]);
    expect(screen.getByText('Times in Paris time')).toBeVisible();
  });

  it('[CL-JOU-14] [IHM-21] writes every backtest status, the import on the owner’s date, and why no game is scheduled', () => {
    render(<PlayersList page={pageOf({ players: [SOREN, DARIO, ILIAS, TEODOR] })} />);

    expect(
      ['Soren Vail', 'Dario Castell', 'Ilias Brenner', 'Teodor Quill'].map((name) => {
        const [, status, backtest, cases, nextGame] = factsOf(name);
        return [status, backtest, cases, nextGame];
      }),
    ).toStrictEqual([
      ['Active', 'Request to do', '1', 'No game scheduledOffseason'],
      ['Active', 'Supplementary request to do', '1', 'No game scheduledTeam eliminated'],
      ['Active', 'Full redo to do', '1', 'No game scheduledSchedule not published'],
      ['Paused', 'Request to do', '1', 'No game scheduled'],
    ]);
  });

  it('[STA-26] [IHM-21] writes a next game whose time is to be determined by its US day and "time TBD", never a clock time', () => {
    render(<PlayersList page={pageOf({ players: [MILO] })} />);

    expect(factsOf('Milo Thorne').at(-1)).toBe('Tue 17 Nov 2026, time TBD');
  });

  it('[IHM-15] gives the first "Backtest" and "Valid case" of the screen their definition, and only the first', () => {
    render(<PlayersList page={pageOf()} />);

    const [first, second] = screen.getAllByRole('listitem');
    expect(
      within(first ?? document.body).getByRole('button', { name: 'Backtest' }),
    ).toHaveAttribute('popovertarget', screen.getByText(BACKTEST_DEFINITION).id);
    expect(
      within(first ?? document.body).getByRole('button', { name: 'Valid case' }),
    ).toBeVisible();
    expect(within(second ?? document.body).queryByRole('button')).not.toBeInTheDocument();
  });

  it.each([
    ['with players', pageOf()],
    ['without any player', pageOf({ players: [], hasFollowedPlayers: false })],
  ])('[IHM-15] gives the title "Players" the definition of a followed player %s', (_, page) => {
    render(<PlayersList page={page} />);

    const title = within(screen.getByRole('heading', { level: 1 })).getByRole('button', {
      name: 'Players',
    });
    expect(title).toHaveAttribute('popovertarget', screen.getByText(FOLLOWED_PLAYER_DEFINITION).id);
  });

  it('[IHM-18] [JOU-28] filters by status through the screen’s address, keeping the status asked', () => {
    const search = pausedSearchForm();

    expect(search).toHaveAttribute('action', '/players');
    const status = within(search).getByRole('combobox', { name: 'Status' });
    expect(status).toHaveAttribute('name', 'status');
    expect(status).toHaveValue('paused');
    expect(
      within(status)
        .getAllByRole('option')
        .map((option) => [option.getAttribute('value'), option.textContent]),
    ).toStrictEqual([
      ['active', 'Active'],
      ['paused', 'Paused'],
      ['withdrawn', 'Withdrawn'],
    ]);
  });

  it('[IHM-18] [JOU-28] searches by name through the screen’s address, keeping the name asked', () => {
    const search = pausedSearchForm();

    expect(search).toHaveAttribute('action', '/players');
    const name = within(search).getByRole('searchbox', { name: 'Search by name' });
    expect(name).toHaveAttribute('name', 'q');
    expect(name).toHaveValue('Var');
    expect(within(search).getByRole('button', { name: 'Show the players' })).toBeVisible();
  });

  it('[IHM-18] moves to the page before and after, keeping the status and the search', () => {
    render(
      <PlayersList
        page={pageOf({ query: { status: 'withdrawn', search: 'Var', page: 2 }, hasNextPage: true })}
      />,
    );

    const pages = screen.getByRole('navigation', { name: 'Pages of the players' });
    expect(within(pages).getByText('Page 2')).toBeVisible();
    expect(within(pages).getByRole('link', { name: 'Previous page' })).toHaveAttribute(
      'href',
      '/players?status=withdrawn&q=Var&page=1',
    );
    expect(within(pages).getByRole('link', { name: 'Next page' })).toHaveAttribute(
      'href',
      '/players?status=withdrawn&q=Var&page=3',
    );
  });

  it('[IHM-18] gives the last page a link to the page before only, and a single page none', () => {
    const { unmount } = render(
      <PlayersList page={pageOf({ query: { status: 'active', search: '', page: 3 } })} />,
    );

    const pages = screen.getByRole('navigation', { name: 'Pages of the players' });
    expect(within(pages).getByRole('link', { name: 'Previous page' })).toHaveAttribute(
      'href',
      '/players?status=active&q=&page=2',
    );
    expect(within(pages).queryByRole('link', { name: 'Next page' })).not.toBeInTheDocument();
    unmount();
    render(<PlayersList page={pageOf({ hasNextPage: true })} />);
    expect(screen.queryByRole('link', { name: 'Previous page' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Next page' })).toBeVisible();
  });

  it('[IHM-18] shows no move between pages when the list holds one page', () => {
    render(<PlayersList page={pageOf()} />);

    expect(
      screen.queryByRole('navigation', { name: 'Pages of the players' }),
    ).not.toBeInTheDocument();
  });

  it('[IHM-21] offers to add a player', () => {
    render(<PlayersList page={pageOf()} />);

    expect(screen.getByRole('link', { name: 'Add a player' })).toHaveAttribute(
      'href',
      '/players/new',
    );
  });

  it('[IHM-54] without any player, says why, recalls the selection criteria and offers "Add a player"', () => {
    render(<PlayersList page={pageOf({ players: [], hasFollowedPlayers: false })} />);

    expect(
      within(screen.getByRole('heading', { level: 1 })).getByRole('button', { name: 'Players' }),
    ).toBeVisible();
    expect(screen.getByRole('heading', { level: 2, name: 'No player followed yet' })).toBeVisible();
    expect(screen.getByText(NO_PLAYER_REASON)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Add a player' })).toHaveAttribute(
      'href',
      '/players/new',
    );
    expect(screen.queryByRole('search')).not.toBeInTheDocument();
  });

  it('[IHM-56] [IHM-18] says when no player has the status or matches the search, and keeps the filter', () => {
    render(
      <PlayersList
        page={pageOf({ query: { status: 'withdrawn', search: 'Zed', page: 1 }, players: [] })}
      />,
    );

    expect(screen.getByRole('heading', { level: 2, name: 'No player to show' })).toBeVisible();
    expect(screen.getByText(NO_MATCH_REASON)).toBeVisible();
    expect(screen.getByRole('search', { name: 'Players' })).toBeVisible();
    expect(screen.queryByText('No player followed yet')).not.toBeInTheDocument();
  });

  it.each([
    ['with players', pageOf({ hasNextPage: true })],
    ['without any player', pageOf({ players: [], hasFollowedPlayers: false })],
    ['without a match', pageOf({ players: [] })],
  ])('[IHM-61] passes the WCAG 2.2 AA checks %s', async (_, page) => {
    const { container } = render(<PlayersList page={page} />);

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
