import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { playerMapping } from './mapping-queries';
import { MappingSection } from './mapping-section';

import type { PlayerMapping } from './mapping-queries';
import type { Candidate } from '@/lib/games';

// The reads prove themselves on a database of their own, in mapping-queries.test.ts.
vi.mock(import('./mapping-queries'), () => ({ playerMapping: vi.fn() }));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const PLAYER_ID = '0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9fff';
const OTHER_ID = '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b';
const TEAM_NAMES = new Map([
  [1, 'Granite Falls Bison'],
  [2, 'Harbor City Herons'],
]);
const IDENTITY: Candidate = {
  sourcePlayerRef: 'x1',
  displayName: 'Merrit Eskdale',
  currentTeamId: 2,
  teamIds: [2, 1],
  firstSeason: '2023-24',
  lastSeason: '2025-26',
  followedAs: null,
};
const CANDIDATES = [
  { ...IDENTITY, isPreselected: false },
  {
    ...IDENTITY,
    sourcePlayerRef: 'x2',
    teamIds: [1],
    lastSeason: '2023-24',
    isPreselected: false,
    followedAs: { playerId: OTHER_ID, displayName: 'Corin Ashdown' },
  },
];

/** The section of the player whose mapping the reads give as `mapping`, once axe has found nothing wrong in it. */
async function shown(mapping: PlayerMapping): Promise<HTMLElement> {
  vi.mocked(playerMapping).mockResolvedValue(mapping);
  const { container } = render(await MappingSection({ playerId: PLAYER_ID }));
  const { violations } = await axe.run(container, WCAG_22_AA);
  expect(violations).toStrictEqual([]);
  expect(playerMapping).toHaveBeenCalledExactlyOnceWith(PLAYER_ID);
  expect(screen.getByRole('heading', { level: 2, name: 'Stats-source mapping' })).toBeVisible();
  return container;
}

describe('MappingSection', () => {
  it('[JOU-12] [IHM-61] says that the mapping is established, with the name, teams and seasons of its identity', async () => {
    await shown({ status: 'established', identity: IDENTITY, teamNames: TEAM_NAMES });

    expect(screen.getByText('Mapping established')).toBeVisible();
    expect(
      screen.getByText(
        'Merrit Eskdale, Harbor City Herons, Granite Falls Bison, seasons 2023-24 to 2025-26',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('[JOU-12] says that the stored directory does not list the identity of an established mapping', async () => {
    await shown({ status: 'established', identity: null, teamNames: TEAM_NAMES });

    expect(screen.getByText('Mapping established')).toBeVisible();
    expect(
      screen.getByText(
        'The stored player directory does not list the identity confirmed for him: its name, teams and seasons cannot be shown.',
      ),
    ).toBeVisible();
  });

  it("[JOU-10] [CL-JOU-04] lists the candidates of a mapping to establish in the order of the search, one already followed with a link to that player's page", async () => {
    await shown({ status: 'to_establish', candidates: CANDIDATES, teamNames: TEAM_NAMES });

    expect(screen.getByText('Mapping to establish')).toBeVisible();
    const list = screen.getByRole('list', { name: 'Candidates in the stats source' });
    const items = within(list).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toStrictEqual([
      'Merrit Eskdale, Harbor City Herons, Granite Falls Bison, seasons 2023-24 to 2025-26',
      'Merrit Eskdale, Granite Falls Bison, season 2023-24, already followed as Corin Ashdown Open the player page',
    ]);
    const links = screen.getAllByRole('link');
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toStrictEqual([
      ['Open the player page', `/players/${OTHER_ID}`],
    ]);
  });

  it('[JOU-10] [IHM-56] says why there is no candidate, and that the search runs again at each statistics update', async () => {
    await shown({ status: 'to_establish', candidates: [], teamNames: TEAM_NAMES });

    expect(screen.getByText('Mapping to establish')).toBeVisible();
    expect(screen.getByRole('heading', { level: 3, name: 'No candidate found yet' })).toBeVisible();
    expect(
      screen.getByText(
        'No identity of the stats source has a name close to his yet. The search runs again at each statistics update.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it.each([
    ['no mapping is recorded', 'not_recorded', 'No stats-source mapping is recorded for him.'],
    [
      'the database is unavailable',
      'unavailable',
      'The app cannot read his stats-source mapping right now: try again in a few minutes.',
    ],
  ] as const)('says in a sentence that %s, with no state', async (_case, status, message) => {
    await shown({ status });

    expect(screen.getByText(message)).toBeVisible();
    expect(screen.queryByText(/^Mapping /u)).not.toBeInTheDocument();
  });

  it('[IHM-15] opens the definition of the mapping from its title', async () => {
    await shown({ status: 'not_recorded' });

    const definition = screen.getByText(
      'The pairing of a followed player with his record in the stats source, which you check and approve.',
    );
    expect(screen.getByRole('button', { name: 'Stats-source mapping' })).toHaveAttribute(
      'popovertarget',
      definition.id,
    );
  });
});
