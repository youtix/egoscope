import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';
import { assertNoBettingWords } from '@/lib/wording';

import { RequestsList } from './requests-list';

import type { RequestsPage } from './queries';
import type { RequestSummary } from '@/lib/backtests';

const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const ZONE = 'Europe/Paris';
// Monday 23 November 2026, 10:00 in Paris.
const AT = toEpochMs(Date.UTC(2026, 10, 23, 9));
// Tuesday 24 November at 19:30 in New York, 01:30 on Wednesday the 25th in Paris.
const TIP_OFF = toEpochMs(Date.UTC(2026, 10, 25, 0, 30));
const BACKTEST_REQUEST_DEFINITION = 'A request to you to run a deep research for one player.';

// Invented players, each with a request in another situation.
const ANSEL: RequestSummary = {
  id: 41,
  reference: 'REQ-2026-0041',
  player: { id: '0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9f01', displayName: 'Ansel Varga' },
  kind: 'initial',
  trigger: 'manual_action',
  origin: 'manual',
  status: 'to_do',
  createdAt: toEpochMs(Date.UTC(2026, 10, 20, 9)),
  rank: 1,
  deadline: { kind: 'game', scheduledStartAt: TIP_OFF, isStartTimeTbd: false },
  nextGame: null,
  lastCopiedAt: null,
  isCopiedTextStale: false,
};
const CORWIN: RequestSummary = {
  ...ANSEL,
  id: 42,
  reference: 'REQ-2026-0042',
  player: { id: '0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9f04', displayName: 'Corwin Ashgrove' },
  trigger: 'detection',
  rank: 2,
  deadline: { kind: 'no_game_scheduled', reason: 'offseason' },
};

/** A page of the list: the requests to do, the first page, unless told otherwise. */
function pageOf(overrides: Partial<RequestsPage> = {}): RequestsPage {
  return {
    query: { status: 'to_do', page: 1 },
    requests: [ANSEL, CORWIN],
    hasNextPage: false,
    zone: ZONE,
    at: AT,
    ...overrides,
  };
}

/** The item of the request of the player named `name`. */
function itemOf(name: string): HTMLElement {
  const item = screen
    .getAllByRole('listitem')
    .find((candidate) => within(candidate).queryByRole('link', { name }) !== null);
  if (item === undefined) {
    throw new Error(`no item for ${name}`);
  }
  return item;
}

/** The values of the facts of the request of `name`, in their order: reference, trigger, deadline. */
const factsOf = (name: string): readonly (string | null)[] =>
  within(itemOf(name))
    .getAllByRole('definition')
    .map((fact) => fact.textContent);

/** `request` with another deadline. */
const withDeadline = (
  request: RequestSummary,
  deadline: RequestSummary['deadline'],
): RequestSummary => ({ ...request, deadline });

describe('RequestsList', () => {
  it('[IHM-26] shows each request with its player, who opens it, its reference, trigger and deadline', () => {
    render(<RequestsList page={pageOf()} />);

    expect(screen.getByRole('link', { name: 'Ansel Varga' })).toHaveAttribute(
      'href',
      '/backtests/41',
    );
    expect(screen.getByRole('link', { name: 'Corwin Ashgrove' })).toHaveAttribute(
      'href',
      '/backtests/42',
    );
    expect(factsOf('Ansel Varga')).toStrictEqual([
      'REQ-2026-0041',
      'Requested by you',
      'Wed 25 Nov 2026, 01:30 — Tuesday evening in the USin 39 h 30',
    ]);
    expect(factsOf('Corwin Ashgrove')).toStrictEqual([
      'REQ-2026-0042',
      'Detection',
      'No game scheduledOffseason',
    ]);
    expect(screen.getByText('Times in Paris time')).toBeVisible();
  });

  it('[BKT-16] [IHM-26] writes the deadline of a game whose time is to be determined in days, and of a game that has started', () => {
    const tbd = withDeadline(ANSEL, {
      kind: 'game',
      scheduledStartAt: TIP_OFF,
      isStartTimeTbd: true,
      daysRemaining: 99,
    });
    const started = withDeadline(CORWIN, {
      kind: 'game',
      scheduledStartAt: toEpochMs(AT - 60_000),
      isStartTimeTbd: false,
    });
    render(<RequestsList page={pageOf({ requests: [tbd, started] })} />);

    expect(factsOf('Ansel Varga')[2]).toBe('Tue 24 Nov 2026, time TBDtomorrow');
    expect(factsOf('Corwin Ashgrove')[2]).toBe('Mon 23 Nov 2026, 09:59The game has started');
  });

  it('[IHM-26] [STA-26] gives each reason why no game is scheduled', () => {
    const reasons = [
      ['offseason', 'Offseason'],
      ['team_eliminated', 'Team eliminated'],
      ['player_without_team', 'Player without a team'],
      ['schedule_not_published', 'Schedule not published'],
    ] as const;
    const requests = reasons.map(([reason], index) => ({
      ...withDeadline(ANSEL, { kind: 'no_game_scheduled', reason }),
      id: 100 + index,
      player: { ...ANSEL.player, displayName: `Player ${reason}` },
    }));
    render(<RequestsList page={pageOf({ requests })} />);

    expect(requests.map(({ player }) => factsOf(player.displayName)[2])).toStrictEqual(
      reasons.map(([, text]) => `No game scheduled${text}`),
    );
  });

  it('[BKT-16] [IHM-26] says why the deadline is unknown when the games could not be read', () => {
    const requests = [
      withDeadline(ANSEL, { kind: 'schedule_not_read', candidates: ['2025-26', '2026-27'] }),
      withDeadline(CORWIN, { kind: 'player_not_found' }),
    ];
    render(<RequestsList page={pageOf({ requests })} />);

    expect(factsOf('Ansel Varga')[2]).toBe('Deadline not known yet: the schedule is not read.');
    expect(factsOf('Corwin Ashgrove')[2]).toBe('Deadline unknown: the player was not found.');
  });

  it('[IHM-26] labels each trigger of a request', () => {
    const triggers = [
      ['manual_action', 'Requested by you'],
      ['detection', 'Detection'],
      ['type_validated', 'Type validated'],
      ['type_reactivated', 'Type reactivated'],
      ['type_broadened', 'Type broadened'],
      ['incomplete_import', 'Incomplete import'],
    ] as const;
    const requests = triggers.map(([trigger], index) => ({
      ...ANSEL,
      trigger,
      id: 200 + index,
      player: { ...ANSEL.player, displayName: `Player ${trigger}` },
    }));
    render(<RequestsList page={pageOf({ requests })} />);

    expect(requests.map(({ player }) => factsOf(player.displayName)[1])).toStrictEqual(
      triggers.map(([, text]) => text),
    );
  });

  it('[IHM-26] [IHM-18] offers the three statuses, the one shown selected, and applies the choice on its button', () => {
    render(<RequestsList page={pageOf({ query: { status: 'imported', page: 1 } })} />);

    const filter = screen.getByRole('search', { name: 'Backtest requests' });
    const status = within(filter).getByRole('combobox', { name: 'Status' });
    expect(
      within(status)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toStrictEqual(['To do', 'Imported', 'Canceled']);
    expect(status).toHaveValue('imported');
    expect(within(filter).getByRole('button', { name: 'Show the requests' })).toBeVisible();
    expect(filter).toHaveAttribute('action', '/backtests');
  });

  it('[IHM-15] opens the definition of a backtest request from the title', () => {
    render(<RequestsList page={pageOf()} />);

    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading).toHaveAccessibleName('Backtest requests');
    expect(within(heading).getByRole('button', { name: 'Backtest requests' })).toHaveAttribute(
      'popovertarget',
      screen.getByText(BACKTEST_REQUEST_DEFINITION).id,
    );
  });

  describe('without a request', () => {
    it('[IHM-26] [IHM-56] says how a request is born when none is to do, and offers the players', () => {
      render(<RequestsList page={pageOf({ requests: [] })} />);

      expect(screen.getByRole('heading', { level: 2, name: 'No request to do' })).toBeVisible();
      expect(
        screen.getByText(
          "A request is born when you ask for a backtest on a player's page, or when a detection, a validated, reactivated or broadened type or an incomplete import calls for one.",
        ),
      ).toBeVisible();
      expect(screen.getByRole('link', { name: 'Open the players' })).toHaveAttribute(
        'href',
        '/players',
      );
    });

    it('[IHM-26] [IHM-56] says when it is imported and when it is canceled that none is', () => {
      const { unmount } = render(
        <RequestsList page={pageOf({ query: { status: 'imported', page: 1 }, requests: [] })} />,
      );
      expect(screen.getByRole('heading', { level: 2, name: 'No request imported' })).toBeVisible();
      expect(
        screen.getByText('A request is imported once you paste its result on its screen.'),
      ).toBeVisible();
      unmount();

      render(
        <RequestsList page={pageOf({ query: { status: 'canceled', page: 1 }, requests: [] })} />,
      );
      expect(screen.getByRole('heading', { level: 2, name: 'No request canceled' })).toBeVisible();
      expect(
        screen.getByText('A request is canceled from its screen, when you no longer need it.'),
      ).toBeVisible();
      expect(screen.queryByRole('link', { name: 'Open the players' })).not.toBeInTheDocument();
    });
  });

  describe('past the last page', () => {
    it('[IHM-18] [IHM-56] says that the page is empty, not that no request exists, and links to page 1 of the status', () => {
      render(
        <RequestsList page={pageOf({ query: { status: 'imported', page: 3 }, requests: [] })} />,
      );

      expect(
        screen.getByRole('heading', { level: 2, name: 'This page has no request' }),
      ).toBeVisible();
      expect(screen.getByText('The requests of this status end before this page.')).toBeVisible();
      expect(screen.getByRole('link', { name: 'Go to the first page' })).toHaveAttribute(
        'href',
        '/backtests?status=imported&page=1',
      );
      expect(screen.queryByText('No request imported')).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Open the players' })).not.toBeInTheDocument();
    });

    it('[IHM-56] keeps the first page of an empty status as the empty state of the status', () => {
      render(<RequestsList page={pageOf({ requests: [] })} />);

      expect(screen.queryByRole('link', { name: 'Go to the first page' })).not.toBeInTheDocument();
    });
  });

  describe('the pages', () => {
    it('[IHM-18] shows no move on a single page, and only the next page on the first of several', () => {
      const { unmount } = render(<RequestsList page={pageOf()} />);
      expect(
        screen.queryByRole('navigation', { name: 'Pages of the requests' }),
      ).not.toBeInTheDocument();
      unmount();

      render(<RequestsList page={pageOf({ hasNextPage: true })} />);
      const pages = screen.getByRole('navigation', { name: 'Pages of the requests' });
      expect(within(pages).getByText('Page 1')).toBeVisible();
      expect(within(pages).getByRole('link', { name: 'Next page' })).toHaveAttribute(
        'href',
        '/backtests?status=to_do&page=2',
      );
      expect(within(pages).queryByRole('link', { name: 'Previous page' })).not.toBeInTheDocument();
    });

    it('[IHM-18] moves back from a later page, keeping the status, and forward while another page follows', () => {
      render(
        <RequestsList
          page={pageOf({ query: { status: 'imported', page: 2 }, hasNextPage: true })}
        />,
      );

      const pages = screen.getByRole('navigation', { name: 'Pages of the requests' });
      expect(within(pages).getByRole('link', { name: 'Previous page' })).toHaveAttribute(
        'href',
        '/backtests?status=imported&page=1',
      );
      expect(within(pages).getByRole('link', { name: 'Next page' })).toHaveAttribute(
        'href',
        '/backtests?status=imported&page=3',
      );
    });

    it('[IHM-18] offers only the previous page on the last page', () => {
      render(<RequestsList page={pageOf({ query: { status: 'to_do', page: 3 } })} />);

      const pages = screen.getByRole('navigation', { name: 'Pages of the requests' });
      expect(within(pages).getByText('Page 3')).toBeVisible();
      expect(within(pages).getByRole('link', { name: 'Previous page' })).toBeVisible();
      expect(within(pages).queryByRole('link', { name: 'Next page' })).not.toBeInTheDocument();
    });
  });

  it('[IHM-61] [IHM-26] passes axe in each state and writes no betting word', async () => {
    const states = [
      pageOf(),
      pageOf({ requests: [] }),
      pageOf({ query: { status: 'to_do', page: 3 }, requests: [] }),
      pageOf({ query: { status: 'imported', page: 2 }, hasNextPage: true }),
    ];
    for (const page of states) {
      const { container, unmount } = render(<RequestsList page={page} />);
      await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
      assertNoBettingWords(container.textContent);
      unmount();
    }
  });
});
