import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { SupplementsSection } from './supplements-section';

import type { SheetSupplementsAction } from './supplement-accept-all-form';
import type { SheetSupplementAction } from './supplement-accept-form';
import type { SupplementProposal } from '@/lib/backtests';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const ACCEPT = 'Accept the supplement';
const ACCEPT_ALL = 'Accept all the supplements';
const LEFT_OUT =
  'The first NBA game of the players left comes after today, so there is nothing to research for them yet.';
const TYPE = { id: 'practice-walkout', name: 'Practice walkout' };
const A = '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b';
const B = '6a1d0c2e-9b8f-4e7a-8c3d-2b1a0f9e8d7c';
const C = '9c8b7a6f-5e4d-4c3b-8a2f-1e0d9c8b7a6f';
const D = '1e2d3c4b-5a6f-4b7c-9d8e-0f1a2b3c4d5e';
const UPDATE = 'Open his request to do and update it: the update adds this type.';
const WAITS = 'Available once the current request is imported or canceled.';
const INTRO =
  'The imported backtest of these players does not cover this type as its sheet now defines it: each line says how to research it.';

/** The proposal of the type to `player`, with `offer`. */
function proposalTo(
  id: string,
  displayName: string,
  offer: SupplementProposal['offer'],
): SupplementProposal {
  return { player: { id, displayName }, offer, proposal: 'type', eventType: TYPE };
}

const PROPOSALS: readonly SupplementProposal[] = [
  proposalTo(A, 'Zeke Marlow', { action: 'create' }),
  proposalTo(B, 'Abel Quinto', {
    action: 'update',
    request: { id: 7, reference: 'REQ-2026-0007', created: false },
  }),
  proposalTo(C, 'Nico Ferrand', {
    action: 'wait',
    request: { id: 9, reference: 'REQ-2026-0009', created: false },
  }),
];

const CREATE = { action: 'create' } as const;
const WAIT = {
  action: 'wait',
  request: { id: 9, reference: 'REQ-2026-0009', created: false },
} as const;

/** The section of `proposals`, whose forms run `action` and `acceptAll`. */
function section(
  proposals: readonly SupplementProposal[],
  action = vi.fn<SheetSupplementAction>(),
  acceptAll = vi.fn<SheetSupplementsAction>(),
) {
  return (
    <SupplementsSection
      action={action}
      acceptAllAction={acceptAll}
      typeId={TYPE.id}
      proposals={proposals}
    />
  );
}

/** Renders the section of `proposals`, whose lines run `action`. */
function shown(proposals: readonly SupplementProposal[], action = vi.fn<SheetSupplementAction>()) {
  return render(section(proposals, action));
}

describe('SupplementsSection', () => {
  it('[BKT-05] [IHM-31] [CL-BKT-26] [CL-IHM-31] shows one line per player: the acceptance of a creation, the request to update, and the wait without a button', async () => {
    const { container } = shown(PROPOSALS);

    const lines = screen.getAllByRole('listitem');
    expect(lines.map((line) => line.textContent)).toStrictEqual([
      `Zeke Marlow${ACCEPT}`,
      `Abel QuintoREQ-2026-0007 ${UPDATE}`,
      `Nico FerrandREQ-2026-0009 ${WAITS}`,
    ]);
    expect(
      lines.map(
        (line) =>
          within(line).queryByRole('link', { name: /^REQ-/u })?.getAttribute('href') ?? null,
      ),
    ).toStrictEqual([null, '/backtests/7', '/backtests/9']);
    expect(lines.map((line) => within(line).queryAllByRole('button').length)).toStrictEqual([
      1, 0, 0,
    ]);
    expect(screen.getByText(INTRO)).toBeVisible();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toMatchObject({ violations: [] });
  });

  it("[IHM-17] links the name of each player to that player's page", () => {
    shown(PROPOSALS);

    expect(
      PROPOSALS.map(({ player }) =>
        screen.getByRole('link', { name: player.displayName }).getAttribute('href'),
      ),
    ).toStrictEqual([`/players/${A}`, `/players/${B}`, `/players/${C}`]);
  });

  it('[BKT-05] sends the acceptance of a line with the type and the player of that line', async () => {
    const action = vi.fn<SheetSupplementAction>().mockResolvedValue({ status: 'succeeded' });
    shown(PROPOSALS, action);

    await userEvent.setup().click(screen.getByRole('button', { name: ACCEPT }));

    await waitFor(() => {
      expect(action).toHaveBeenCalledExactlyOnceWith({ typeId: TYPE.id, playerId: A });
    });
  });

  it.each([
    ['none', [proposalTo(A, 'Zeke Marlow', WAIT)], 0],
    ['one, beside a request to update and one to wait for', PROPOSALS, 0],
    ['two', [...PROPOSALS, proposalTo(D, 'Dario Penn', CREATE)], 1],
  ])(
    '[BKT-05] offers to accept all the supplements from two to create on: %s',
    async (_case, proposals, controls) => {
      const { container } = shown(proposals);

      expect(screen.queryAllByRole('button', { name: ACCEPT_ALL })).toHaveLength(controls);
      // Each acceptance has a form of its own, which stands in no other.
      const forms = screen
        .queryAllByRole<HTMLButtonElement>('button', { name: /^Accept/u })
        .flatMap((button) => button.form ?? []);
      expect(new Set(forms).size).toBe(
        screen.queryAllByRole('button', { name: /^Accept/u }).length,
      );
      expect(
        forms.filter((form) => forms.some((outer) => outer !== form && outer.contains(form))),
      ).toStrictEqual([]);
      await expect(axe.run(container, WCAG_22_AA)).resolves.toMatchObject({ violations: [] });
    },
  );

  it('[BKT-05] [CL-BKT-10] accepts them all for the type, then shows the request of each line served, and why the players left are left', async () => {
    const acceptAll = vi.fn<SheetSupplementsAction>().mockResolvedValue({ status: 'succeeded' });
    const rookies = [proposalTo(B, 'Abel Quinto', CREATE), proposalTo(C, 'Nico Ferrand', CREATE)];
    const one = vi.fn<SheetSupplementAction>();
    const before = [proposalTo(A, 'Zeke Marlow', CREATE), ...rookies];
    const { rerender } = render(section(before, one, acceptAll));

    await userEvent.setup().click(screen.getByRole('button', { name: ACCEPT_ALL }));
    await waitFor(() => {
      expect(acceptAll).toHaveBeenCalledExactlyOnceWith(TYPE.id);
    });
    // The sheet as the refresh of the action reads it again.
    rerender(section([proposalTo(A, 'Zeke Marlow', WAIT), ...rookies], one, acceptAll));

    expect(await screen.findByText(LEFT_OUT)).toBeVisible();
    expect(screen.getAllByRole('listitem').map((line) => line.textContent)).toStrictEqual([
      `Zeke MarlowREQ-2026-0009 ${WAITS}`,
      `Abel Quinto${ACCEPT}`,
      `Nico Ferrand${ACCEPT}`,
    ]);

    // With a single player left, the control goes, with what it said.
    rerender(section([proposalTo(B, 'Abel Quinto', CREATE)], one, acceptAll));
    expect(screen.queryByRole('button', { name: ACCEPT_ALL })).not.toBeInTheDocument();
    expect(screen.queryByText(LEFT_OUT)).not.toBeInTheDocument();
  });

  it('[IHM-15] opens the definition of a supplementary request at the heading of the section', () => {
    shown(PROPOSALS);

    const heading = screen.getByRole('heading', { level: 2 });

    expect(within(heading).getByRole('button', { name: 'Supplementary requests' })).toBeVisible();
  });

  it('[IHM-56] says why the section is empty when no supplement is proposed', async () => {
    const { container } = shown([]);

    expect(
      screen.getByRole('heading', { level: 3, name: 'No supplementary request proposed' }),
    ).toBeVisible();
    expect(
      screen.getByText(
        'No player with an imported backtest lacks this type, so there is nothing to request for it now.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument();
    expect(screen.queryByText(INTRO)).not.toBeInTheDocument();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toMatchObject({ violations: [] });
  });
});
