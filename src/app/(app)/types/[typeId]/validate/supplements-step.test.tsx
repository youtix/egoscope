import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { SupplementsStep } from './supplements-step';

import type { AcceptanceState, AcceptanceTarget } from './schema';
import type { SupplementProposal } from '@/lib/backtests';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const ACCEPT = 'Accept the supplement';
const TYPE = { id: 'contract-dispute', name: 'Contract dispute' };
const A = '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b';
const B = '6a1d0c2e-9b8f-4e7a-8c3d-2b1a0f9e8d7c';
const C = '9c8b7a6f-5e4d-4c3b-8a2f-1e0d9c8b7a6f';
const UPDATE = 'Open his request to do and update it: the update adds this type.';
const WAITS = 'Available once the current request is imported or canceled.';
const INTRO =
  'These players have an imported backtest that lacks this type: each line says how to research it for him.';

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

/** The browser going off or back on line, as the network does. */
function connection(isOnline: boolean): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(isOnline);
  act(() => {
    globalThis.dispatchEvent(new Event(isOnline ? 'online' : 'offline'));
  });
}

describe('SupplementsStep', () => {
  type Action = (
    target: AcceptanceTarget,
    previous: AcceptanceState,
    formData: FormData,
  ) => Promise<AcceptanceState>;

  it('[CA-TAX-11] [CL-BKT-26] [CL-IHM-31] offers the acceptance of a creation, the request to update, and the wait, one line per player', async () => {
    const action = vi.fn<Action>().mockResolvedValue({ status: 'succeeded' });
    const { container } = render(
      <SupplementsStep action={action} typeId="contract-dispute" proposals={PROPOSALS} />,
    );

    const lines = screen.getAllByRole('listitem');
    expect(lines.map((item) => item.textContent)).toStrictEqual([
      `Zeke Marlow${ACCEPT}`,
      `Abel QuintoREQ-2026-0007 ${UPDATE}`,
      `Nico FerrandREQ-2026-0009 ${WAITS}`,
    ]);
    expect(
      lines.map((line) => within(line).queryByRole('link')?.getAttribute('href') ?? null),
    ).toStrictEqual([null, '/backtests/7', '/backtests/9']);
    expect(screen.getByText(INTRO)).toBeVisible();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);

    await userEvent.setup().click(screen.getByRole('button', { name: ACCEPT }));

    await waitFor(() => {
      expect(action.mock.calls.map(([target]) => target)).toStrictEqual([
        { typeId: 'contract-dispute', playerId: A },
      ]);
    });
  });

  it('[IHM-15] opens the definition of a supplementary request at the heading of the step', () => {
    render(
      <SupplementsStep action={vi.fn<Action>()} typeId="contract-dispute" proposals={PROPOSALS} />,
    );

    const heading = screen.getByRole('heading', { level: 2 });
    expect(within(heading).getByRole('button', { name: 'Supplementary requests' })).toBeVisible();
  });

  it('[IHM-57] [IHM-58] makes "Accept the supplement" unavailable offline, and says why', () => {
    render(
      <SupplementsStep action={vi.fn<Action>()} typeId="contract-dispute" proposals={PROPOSALS} />,
    );
    connection(false);

    expect(screen.getByRole('button', { name: ACCEPT })).toBeDisabled();
    expect(screen.getByRole('button', { name: ACCEPT })).toHaveAccessibleDescription(
      'Unavailable offline: connect to the internet to do this.',
    );
    connection(true);
    expect(screen.getByRole('button', { name: ACCEPT })).toBeEnabled();
  });

  it('[BKT-05] shows why an acceptance was refused', async () => {
    const message =
      'This supplement is no longer proposed. Reload the page to see what is proposed now.';
    const { container } = render(
      <SupplementsStep
        action={vi.fn<Action>().mockResolvedValue({ status: 'failed', message })}
        typeId="contract-dispute"
        proposals={PROPOSALS.slice(0, 1)}
      />,
    );

    await userEvent.setup().click(screen.getByRole('button', { name: ACCEPT }));

    const summary = await screen.findByRole('alert', { name: 'The supplement was not accepted' });
    expect(within(summary).getByText(message)).toBeVisible();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-56] says why no supplementary request is proposed when no player lacks the type', async () => {
    const { container } = render(
      <SupplementsStep action={vi.fn<Action>()} typeId="contract-dispute" proposals={[]} />,
    );

    expect(
      screen.getByRole('heading', { level: 3, name: 'No supplementary request proposed' }),
    ).toBeVisible();
    expect(
      screen.getByText(
        'No player with an imported backtest lacks this type, so there is nothing to request for it now.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
