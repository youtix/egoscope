import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { UnlinkForm } from './unlink-form';

import type { UnlinkFormProps } from './unlink-form';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const DESCRIPTION =
  'All sending stops, the messages not sent yet are discarded, and a link code that waits is cancelled. You can link a chat again.';
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const UNLINKED = 'Telegram unlinked: the app sends no message any more.';
const NOT_DONE = 'The app cannot unlink Telegram right now: try again in a few minutes.';

/** Sets whether the device is online. */
function setOnline(isOnline: boolean): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(isOnline);
}

const expectAccessible = async (): Promise<void> => {
  await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
};

/** Opens the confirmation of "Unlink" and gives its dialog. */
async function openConfirmation(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await user.click(screen.getByRole('button', { name: 'Unlink' }));
  return screen.findByRole('alertdialog', { name: 'Unlink Telegram?' });
}

/** Waits until the confirmation has closed. */
async function confirmationClosed(): Promise<void> {
  await waitFor(() => {
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
}

describe('UnlinkForm', () => {
  type Action = UnlinkFormProps['action'];

  beforeEach(() => {
    setOnline(true);
  });

  it('[TEL-30] asks first what follows, and sends nothing when the confirmation is closed without agreeing', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>().mockResolvedValue({});
    render(<UnlinkForm action={action} isOffered />);
    await expectAccessible();

    const dialog = await openConfirmation(user);
    expect(within(dialog).getByText(DESCRIPTION)).toBeVisible();
    await expectAccessible();
    await user.click(within(dialog).getByRole('button', { name: 'Keep the link' }));
    await confirmationClosed();
    await openConfirmation(user);
    await user.keyboard('{Escape}');
    await confirmationClosed();

    expect(action).not.toHaveBeenCalled();
  });

  it('[TEL-30] sends the unlinking once agreed to, and keeps its outcome back while unlinking is still offered', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>().mockResolvedValue({ notice: UNLINKED });
    render(<UnlinkForm action={action} isOffered />);

    const dialog = await openConfirmation(user);
    await user.click(within(dialog).getByRole('button', { name: 'Unlink Telegram' }));
    await waitFor(() => {
      expect(action).toHaveBeenCalledOnce();
    });

    expect(screen.queryByText(UNLINKED)).not.toBeInTheDocument();
  });

  it('[TEL-30] tells the outcome once nothing is left to unlink, and no longer once a chat is linked again', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>().mockResolvedValue({ notice: UNLINKED });
    const view = render(<UnlinkForm action={action} isOffered />);
    const dialog = await openConfirmation(user);
    await user.click(within(dialog).getByRole('button', { name: 'Unlink Telegram' }));

    view.rerender(<UnlinkForm action={action} isOffered={false} />);
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(UNLINKED);
    });
    expect(screen.queryByRole('button', { name: 'Unlink' })).not.toBeInTheDocument();
    await expectAccessible();

    view.rerender(<UnlinkForm action={action} isOffered />);
    expect(screen.queryByText(UNLINKED)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unlink' })).toBeEnabled();
  });

  it('[TEL-30] says why the unlinking could not be made, the button left to try again', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>().mockResolvedValue({ message: NOT_DONE });
    render(<UnlinkForm action={action} isOffered />);

    const dialog = await openConfirmation(user);
    await user.click(within(dialog).getByRole('button', { name: 'Unlink Telegram' }));

    expect(await screen.findByRole('heading', { name: 'Telegram was not unlinked' })).toBeVisible();
    expect(screen.getByText(NOT_DONE)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Unlink' })).toBeEnabled();
    await expectAccessible();
  });

  it('[TEL-30] drops the refusal once nothing is left to unlink, no button left to try again', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>().mockResolvedValue({ message: NOT_DONE });
    const view = render(<UnlinkForm action={action} isOffered />);
    const dialog = await openConfirmation(user);
    await user.click(within(dialog).getByRole('button', { name: 'Unlink Telegram' }));
    expect(await screen.findByRole('heading', { name: 'Telegram was not unlinked' })).toBeVisible();

    view.rerender(<UnlinkForm action={action} isOffered={false} />);

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(NOT_DONE)).not.toBeInTheDocument();
    await expectAccessible();
  });

  it('[IHM-58] disables "Unlink" offline and says why', async () => {
    setOnline(false);
    render(<UnlinkForm action={vi.fn<Action>()} isOffered />);

    const button = screen.getByRole('button', { name: 'Unlink' });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(OFFLINE_REASON);
    await expectAccessible();
  });
});
