import { act, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { SupplementAcceptForm } from './supplement-accept-form';

import type { SheetSupplementAction } from './supplement-accept-form';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const ACCEPT = 'Accept the supplement';
const TARGET = { typeId: 'practice-walkout', playerId: '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b' };
const GONE = 'This player is no longer followed. Open the players list to choose another.';

/** The browser going off or back on line, as the network does. */
function connection(isOnline: boolean): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(isOnline);
  act(() => {
    globalThis.dispatchEvent(new Event(isOnline ? 'online' : 'offline'));
  });
}

describe('SupplementAcceptForm', () => {
  it('[BKT-05] sends the target of its line, and shows no refusal after an acceptance', async () => {
    const user = userEvent.setup();
    const action = vi.fn<SheetSupplementAction>().mockResolvedValue({ status: 'succeeded' });
    const { container } = render(<SupplementAcceptForm action={action} target={TARGET} />);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toMatchObject({ violations: [] });

    await user.click(screen.getByRole('button', { name: ACCEPT }));

    await waitFor(() => {
      expect(action).toHaveBeenCalledExactlyOnceWith(TARGET);
    });
    expect(screen.queryByText('The supplement was not accepted')).not.toBeInTheDocument();
  });

  it('[BKT-05] shows the refusal of the last attempt under its title, and keeps its button', async () => {
    const user = userEvent.setup();
    const action = vi
      .fn<SheetSupplementAction>()
      .mockResolvedValue({ status: 'failed', message: GONE });
    const { container } = render(<SupplementAcceptForm action={action} target={TARGET} />);

    await user.click(screen.getByRole('button', { name: ACCEPT }));

    expect(await screen.findByText(GONE)).toBeVisible();
    expect(screen.getByText('The supplement was not accepted')).toBeVisible();
    expect(screen.getByRole('button', { name: ACCEPT })).toBeEnabled();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toMatchObject({ violations: [] });
  });

  it('[IHM-58] makes its button unavailable offline, says why, and offers it again back online', async () => {
    const { container } = render(
      <SupplementAcceptForm action={vi.fn<SheetSupplementAction>()} target={TARGET} />,
    );

    connection(false);

    const button = screen.getByRole('button', { name: ACCEPT });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(
      'Unavailable offline: connect to the internet to do this.',
    );
    await expect(axe.run(container, WCAG_22_AA)).resolves.toMatchObject({ violations: [] });
    connection(true);
    expect(screen.getByRole('button', { name: ACCEPT })).toBeEnabled();
  });
});
