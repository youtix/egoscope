import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { confirmIdentity } from './mapping-actions';
import { reopenMapping } from './mapping-change-actions';
import { playerMapping } from './mapping-queries';
import { MappingSection } from './mapping-section';

import type { PlayerMapping } from './mapping-queries';
import type { Candidate } from '@/lib/games';

// The reads prove themselves on a database of their own, in mapping-queries.test.ts.
vi.mock(import('./mapping-queries'), () => ({ playerMapping: vi.fn() }));
// So do the actions, in mapping-actions.test.ts and mapping-change-actions.test.ts.
vi.mock(import('./mapping-actions'), () => ({ confirmIdentity: vi.fn() }));
vi.mock(import('./mapping-change-actions'), () => ({ reopenMapping: vi.fn() }));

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
const CHOICE = { ...IDENTITY, isPreselected: false };
const PRESELECTED = { ...IDENTITY, sourcePlayerRef: 'x3', teamIds: [2], isPreselected: true };
const FOLLOWED = {
  ...IDENTITY,
  sourcePlayerRef: 'x2',
  teamIds: [1],
  lastSeason: '2023-24',
  isPreselected: false,
  followedAs: { playerId: OTHER_ID, displayName: 'Corin Ashdown' },
};
const CONFIRM = 'Confirm this identity';
const CHANGE = 'Change the mapping';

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

  it.each([
    ['the directory lists the identity', IDENTITY],
    ['the directory does not list the identity', null],
  ])("[JOU-12] changes that player's mapping when %s", async (_case, identity) => {
    vi.mocked(reopenMapping).mockReset().mockResolvedValue({});
    const user = userEvent.setup();
    await shown({ status: 'established', identity, teamNames: TEAM_NAMES });

    await user.click(screen.getByRole('button', { name: CHANGE }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: CHANGE }));

    await waitFor(() => {
      expect(vi.mocked(reopenMapping).mock.calls.map(([playerId]) => playerId)).toStrictEqual([
        PLAYER_ID,
      ]);
    });
    expect(screen.queryByRole('button', { name: CONFIRM })).not.toBeInTheDocument();
  });

  it("[JOU-10] [CL-JOU-04] [CL-TRV-14] offers the candidates in the order of the search, the preselected one chosen, and one already followed as a line with a link to that player's page", async () => {
    await shown({
      status: 'to_establish',
      candidates: [CHOICE, FOLLOWED, PRESELECTED],
      teamNames: TEAM_NAMES,
    });

    expect(screen.getByText('Mapping to establish')).toBeVisible();
    expect(screen.getAllByRole('radio')).toStrictEqual([
      screen.getByRole('radio', {
        name: 'Merrit Eskdale, Harbor City Herons, Granite Falls Bison, seasons 2023-24 to 2025-26',
        checked: false,
      }),
      screen.getByRole('radio', {
        name: 'Merrit Eskdale, Harbor City Herons, seasons 2023-24 to 2025-26',
        checked: true,
      }),
    ]);
    const list = screen.getByRole('list', { name: 'Already among your players' });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toStrictEqual([
      'Merrit Eskdale, Granite Falls Bison, season 2023-24, already followed as Corin Ashdown Open the player page',
    ]);
    const links = screen.getAllByRole('link');
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toStrictEqual([
      ['Open the player page', `/players/${OTHER_ID}`],
    ]);
  });

  it("[JOU-10] confirms the candidate chosen as that player's identity", async () => {
    vi.mocked(confirmIdentity).mockReset().mockResolvedValue({});
    const user = userEvent.setup();
    await shown({ status: 'to_establish', candidates: [CHOICE], teamNames: TEAM_NAMES });

    await user.click(screen.getByRole('radio'));
    await user.click(screen.getByRole('button', { name: CONFIRM }));

    await waitFor(() => {
      expect(
        vi
          .mocked(confirmIdentity)
          .mock.calls.map(([playerId, , formData]) => [playerId, formData.get('identity')]),
      ).toStrictEqual([[PLAYER_ID, 'x1']]);
    });
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: CHANGE })).not.toBeInTheDocument();
  });

  it('[CL-JOU-04] has no form when every candidate is already followed', async () => {
    await shown({ status: 'to_establish', candidates: [FOLLOWED], teamNames: TEAM_NAMES });

    expect(screen.getByRole('listitem')).toHaveTextContent('already followed as Corin Ashdown');
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: CONFIRM })).not.toBeInTheDocument();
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
