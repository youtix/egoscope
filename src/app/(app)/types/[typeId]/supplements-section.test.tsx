import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { SupplementsSection } from './supplements-section';

import type { SheetSupplementAction } from './supplement-accept-form';
import type { SupplementProposal } from '@/lib/backtests';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const ACCEPT = 'Accept the supplement';
const TYPE = { id: 'practice-walkout', name: 'Practice walkout' };
const A = '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b';
const B = '6a1d0c2e-9b8f-4e7a-8c3d-2b1a0f9e8d7c';
const C = '9c8b7a6f-5e4d-4c3b-8a2f-1e0d9c8b7a6f';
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

/** The section of `proposals`, whose forms run `action`. */
function shown(proposals: readonly SupplementProposal[], action = vi.fn<SheetSupplementAction>()) {
  return render(<SupplementsSection action={action} typeId={TYPE.id} proposals={proposals} />);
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
      lines.map((line) => within(line).queryByRole('link')?.getAttribute('href') ?? null),
    ).toStrictEqual([null, '/backtests/7', '/backtests/9']);
    expect(lines.map((line) => within(line).queryAllByRole('button').length)).toStrictEqual([
      1, 0, 0,
    ]);
    expect(screen.getByText(INTRO)).toBeVisible();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toMatchObject({ violations: [] });
  });

  it('[BKT-05] sends the acceptance of a line with the type and the player of that line', async () => {
    const action = vi.fn<SheetSupplementAction>().mockResolvedValue({ status: 'succeeded' });
    shown(PROPOSALS, action);

    await userEvent.setup().click(screen.getByRole('button', { name: ACCEPT }));

    await waitFor(() => {
      expect(action).toHaveBeenCalledExactlyOnceWith({ typeId: TYPE.id, playerId: A });
    });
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
