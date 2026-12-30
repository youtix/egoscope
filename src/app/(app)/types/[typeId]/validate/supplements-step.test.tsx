import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { SupplementsStep } from './supplements-step';

import type { AcceptAllAction } from './accept-all-form';
import type { AcceptAction } from './accept-form';
import type { SupplementProposal } from '@/lib/backtests';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const ACCEPT = 'Accept the supplement';
const ACCEPT_ALL = 'Accept all the supplements';
const LEFT_OUT =
  'The first NBA game of the players left comes after today, so there is nothing to research for them yet.';
const TYPE = { id: 'contract-dispute', name: 'Contract dispute' };
const A = '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b';
const B = '6a1d0c2e-9b8f-4e7a-8c3d-2b1a0f9e8d7c';
const D = '1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e';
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

const FIRST = proposalTo(A, 'Zeke Marlow', { action: 'create' });
const SECOND = proposalTo(D, 'Milo Danvers', { action: 'create' });
/** The proposal to a player whose request to do is waited for. */
const requested = (id: string, name: string): SupplementProposal =>
  proposalTo(id, name, {
    action: 'wait',
    request: { id: 11, reference: 'REQ-2026-0011', created: false },
  });

/** The step of `proposals`, whose control for all runs `acceptAll`. */
const step = (proposals: readonly SupplementProposal[], acceptAll: AcceptAllAction) => (
  <SupplementsStep
    action={vi.fn<AcceptAction>()}
    acceptAllAction={acceptAll}
    typeId="contract-dispute"
    proposals={proposals}
  />
);

/** The browser going off or back on line, as the network does. */
function connection(isOnline: boolean): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(isOnline);
  act(() => {
    globalThis.dispatchEvent(new Event(isOnline ? 'online' : 'offline'));
  });
}

describe('SupplementsStep', () => {
  it('[CA-TAX-11] [CL-BKT-26] [CL-IHM-31] offers the acceptance of a creation, the request to update, and the wait, one line per player', async () => {
    const action = vi.fn<AcceptAction>().mockResolvedValue({ status: 'succeeded' });
    const { container } = render(
      <SupplementsStep
        action={action}
        acceptAllAction={vi.fn<AcceptAllAction>()}
        typeId="contract-dispute"
        proposals={PROPOSALS}
      />,
    );

    const lines = screen.getAllByRole('listitem');
    expect(lines.map((item) => item.textContent)).toStrictEqual([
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
    expect(screen.getByText(INTRO)).toBeVisible();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);

    await userEvent.setup().click(screen.getByRole('button', { name: ACCEPT }));

    await waitFor(() => {
      expect(action.mock.calls.map(([target]) => target)).toStrictEqual([
        { typeId: 'contract-dispute', playerId: A },
      ]);
    });
  });

  it("[IHM-17] links the name of each player to that player's page", () => {
    render(step(PROPOSALS, vi.fn<AcceptAllAction>()));

    expect(
      PROPOSALS.map(({ player }) =>
        screen.getByRole('link', { name: player.displayName }).getAttribute('href'),
      ),
    ).toStrictEqual([`/players/${A}`, `/players/${B}`, `/players/${C}`]);
  });

  it('[IHM-15] opens the definition of a supplementary request at the heading of the step', () => {
    render(
      <SupplementsStep
        action={vi.fn<AcceptAction>()}
        acceptAllAction={vi.fn<AcceptAllAction>()}
        typeId="contract-dispute"
        proposals={PROPOSALS}
      />,
    );

    const heading = screen.getByRole('heading', { level: 2 });
    expect(within(heading).getByRole('button', { name: 'Supplementary requests' })).toBeVisible();
  });

  it('[IHM-57] [IHM-58] makes "Accept the supplement" unavailable offline, and says why', () => {
    render(
      <SupplementsStep
        action={vi.fn<AcceptAction>()}
        acceptAllAction={vi.fn<AcceptAllAction>()}
        typeId="contract-dispute"
        proposals={PROPOSALS}
      />,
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
        action={vi.fn<AcceptAction>().mockResolvedValue({ status: 'failed', message })}
        acceptAllAction={vi.fn<AcceptAllAction>()}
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
      <SupplementsStep
        action={vi.fn<AcceptAction>()}
        acceptAllAction={vi.fn<AcceptAllAction>()}
        typeId="contract-dispute"
        proposals={[]}
      />,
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

  describe('the control for all', () => {
    it.each([
      ['none to create', PROPOSALS.slice(1), 0],
      ['one to create, beside a request to update and one to wait for', PROPOSALS, 0],
      ['two to create', [FIRST, SECOND], 1],
      ['two to create beside the requests of others', [...PROPOSALS, SECOND], 1],
    ])('[BKT-05] shows from two supplements to create on: %s', (_, proposals, shown) => {
      render(step(proposals, vi.fn<AcceptAllAction>()));

      expect(screen.queryAllByRole('button', { name: ACCEPT_ALL })).toHaveLength(shown);
    });

    it('[BKT-05] [CL-BKT-10] accepts for the type of the step, and says why players are left while two are', async () => {
      const acceptAll = vi.fn<AcceptAllAction>().mockResolvedValue({ status: 'succeeded' });
      const third = proposalTo(B, 'Abel Quinto', { action: 'create' });
      const { rerender } = render(step([FIRST, SECOND, third], acceptAll));

      await userEvent.setup().click(screen.getByRole('button', { name: ACCEPT_ALL }));
      // The screen read again: one player served, two left out.
      rerender(step([FIRST, SECOND, requested(B, 'Abel Quinto')], acceptAll));

      expect(await screen.findByText(LEFT_OUT)).toBeVisible();
      expect(screen.getByRole('button', { name: ACCEPT_ALL })).toBeEnabled();
      expect(acceptAll).toHaveBeenCalledExactlyOnceWith('contract-dispute');
    });

    it('[BKT-05] goes, with its reason, once an acceptance leaves a single supplement to create', async () => {
      const acceptAll = vi.fn<AcceptAllAction>().mockResolvedValue({ status: 'succeeded' });
      const { rerender } = render(step([FIRST, SECOND], acceptAll));

      await userEvent.setup().click(screen.getByRole('button', { name: ACCEPT_ALL }));
      // The success is shown, so that the reason would be there if the control were.
      expect(await screen.findByText(LEFT_OUT)).toBeVisible();
      rerender(step([FIRST, requested(D, 'Milo Danvers')], acceptAll));

      expect(screen.queryByText(LEFT_OUT)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: ACCEPT })).toBeEnabled();
      expect(screen.queryByRole('button', { name: ACCEPT_ALL })).not.toBeInTheDocument();
    });
  });
});
