import { act, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { SupplementAcceptAllForm } from './supplement-accept-all-form';

import type { SheetSupplementsAction } from './supplement-accept-all-form';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const ACCEPT_ALL = 'Accept all the supplements';
const TYPE = 'contract-dispute';
const LEFT_OUT =
  'The first NBA game of the players left comes after today, so there is nothing to research for them yet.';

/** The browser going off or back on line, as the network does. */
function connection(isOnline: boolean): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(isOnline);
  act(() => {
    globalThis.dispatchEvent(new Event(isOnline ? 'online' : 'offline'));
  });
}

describe('SupplementAcceptAllForm', () => {
  it('[BKT-05] [CL-BKT-10] accepts for the type it was given, then says why players are left while it still shows', async () => {
    const action = vi.fn<SheetSupplementsAction>().mockResolvedValue({ status: 'succeeded' });
    const { container } = render(<SupplementAcceptAllForm action={action} typeId={TYPE} />);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);

    await userEvent.setup().click(screen.getByRole('button', { name: ACCEPT_ALL }));

    expect(await screen.findByText(LEFT_OUT)).toBeVisible();
    expect(action).toHaveBeenCalledExactlyOnceWith(TYPE);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[BKT-05] shows why the acceptance was refused, and not that players are left', async () => {
    const message =
      'These supplements are no longer proposed. Reload the page to see what is proposed now.';
    const action = vi.fn<SheetSupplementsAction>().mockResolvedValue({ status: 'failed', message });
    const { container } = render(<SupplementAcceptAllForm action={action} typeId={TYPE} />);

    await userEvent.setup().click(screen.getByRole('button', { name: ACCEPT_ALL }));

    const summary = await screen.findByRole('alert', { name: 'No supplement was accepted' });
    expect(within(summary).getByText(message)).toBeVisible();
    expect(screen.queryByText(LEFT_OUT)).not.toBeInTheDocument();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-57] [IHM-58] makes "Accept all the supplements" unavailable offline, and says why', async () => {
    const { container } = render(<SupplementAcceptAllForm action={vi.fn()} typeId={TYPE} />);
    connection(false);

    const button = screen.getByRole('button', { name: ACCEPT_ALL });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(
      'Unavailable offline: connect to the internet to do this.',
    );
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    connection(true);
    expect(screen.getByRole('button', { name: ACCEPT_ALL })).toBeEnabled();
  });
});
