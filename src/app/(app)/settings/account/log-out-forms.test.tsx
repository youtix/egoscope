import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { IDBFactory } from 'fake-indexeddb';
import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { hasUnsentDeviceDrafts, usePasteDraft } from '@/lib/device-drafts';

import { LogOutForms } from './log-out-forms';

import type { LogOutState } from './form-input';
import type { DraftServer, DraftTarget } from '@/lib/device-drafts';

type Action = (previous: LogOutState, formData: FormData) => Promise<LogOutState>;

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const LOG_OUT = 'Log out';
const LOG_OUT_EVERYWHERE = 'Log out of all devices';
const WARNING =
  'This device holds a draft that has not reached the server yet: logging out erases it. Drafts already on the server stay retrievable from their request.';
const UNCHECKED_WARNING =
  'This device could not look for drafts that have not reached the server yet: logging out erases any it holds. Drafts already on the server stay retrievable from their request.';
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const READING_REASON =
  'Unavailable for a moment: the app is looking on this device for drafts that have not reached the server yet.';
const NOT_DONE = 'The app cannot log you out right now: try again in a few minutes.';
const IMPORT: DraftTarget = { kind: 'research_result', requestId: 1 };
const PASTED = 'EVENT 1: the Redwater Foxes forward changes agents.';

/** A call of a device offline, which never reaches the server. */
const offline = async () => {
  await Promise.resolve();
  throw new TypeError('Failed to fetch');
};
const unreachable: DraftServer = { check: offline, load: offline, save: offline, discard: offline };

/** Sets whether the device is online. */
function setOnline(isOnline: boolean): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(isOnline);
}

/**
 * Types a draft on the import screen while the device is offline, so that it never reaches
 * the server, as the import screen keeps it through `usePasteDraft`, then leaves that screen.
 */
async function typeUnsentDraft(): Promise<void> {
  const view = renderHook(() => usePasteDraft(IMPORT, unreachable));
  await waitFor(() => {
    expect(view.result.current.ready).toBe(true);
  });
  act(() => {
    view.result.current.change(PASTED);
  });
  await waitFor(async () => {
    expect(await hasUnsentDeviceDrafts()).toBe(true);
  });
  view.unmount();
}

/** The two logouts, each with its own action. */
function renderForms(thisDevice: Action, allDevices: Action = vi.fn<Action>()) {
  render(<LogOutForms thisDevice={thisDevice} allDevices={allDevices} />);
}

/** Waits until the button `name` ends the session at once: the device has read its drafts, none unsent. */
async function logOutButton(name: string): Promise<HTMLElement> {
  await waitFor(() => {
    expect(screen.getByRole('button', { name })).toBeEnabled();
  });
  return screen.getByRole('button', { name });
}

/** Waits until the button `name` opens a confirmation: the device has read its drafts. */
async function confirmationOf(name: string): Promise<HTMLElement> {
  await waitFor(() => {
    expect(screen.getByRole('button', { name })).toHaveAttribute('aria-haspopup', 'dialog');
  });
  return screen.getByRole('button', { name });
}

describe('the logouts of the account settings', () => {
  beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    setOnline(true);
  });

  it('[IHM-08] [TRV-62] without a draft on the device, ends at once the sessions of the logout chosen, each by its own action', async () => {
    const user = userEvent.setup();
    const thisDevice = vi.fn<Action>().mockResolvedValue({});
    const allDevices = vi.fn<Action>().mockResolvedValue({});
    renderForms(thisDevice, allDevices);

    await user.click(await logOutButton(LOG_OUT));
    await waitFor(() => {
      expect(thisDevice).toHaveBeenCalledOnce();
    });
    await user.click(await logOutButton(LOG_OUT_EVERYWHERE));
    await waitFor(() => {
      expect(allDevices).toHaveBeenCalledOnce();
    });

    expect(thisDevice).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-08] [CL-IHM-10] warns before a logout that a draft not yet sent would be erased and that one on the server stays retrievable, and sends nothing on Stay logged in', async () => {
    const user = userEvent.setup();
    await typeUnsentDraft();
    const thisDevice = vi.fn<Action>().mockResolvedValue({});
    const allDevices = vi.fn<Action>().mockResolvedValue({});
    renderForms(thisDevice, allDevices);

    await user.click(await confirmationOf(LOG_OUT_EVERYWHERE));
    const warning = screen.getByRole('alertdialog', { name: 'Log out of all devices?' });
    expect(warning).toHaveAccessibleDescription(WARNING);
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    await user.click(within(warning).getByRole('button', { name: 'Stay logged in' }));
    expect(allDevices).not.toHaveBeenCalled();

    await user.click(await confirmationOf(LOG_OUT));
    const asked = screen.getByRole('alertdialog', { name: 'Log out of this device?' });
    await user.click(within(asked).getByRole('button', { name: 'Erase the draft and log out' }));

    await waitFor(() => {
      expect(thisDevice).toHaveBeenCalledOnce();
    });
    expect(allDevices).not.toHaveBeenCalled();
  });

  it('[IHM-08] [CL-IHM-10] keeps both logouts unavailable, and says why, until the device has read its drafts, so that a tap at once erases no draft unwarned', async () => {
    const user = userEvent.setup();
    await typeUnsentDraft();
    const thisDevice = vi.fn<Action>().mockResolvedValue({});
    const allDevices = vi.fn<Action>().mockResolvedValue({});
    renderForms(thisDevice, allDevices);

    // At once, before the device has read its drafts: a disabled button sends nothing.
    const shownAtOnce = [LOG_OUT, LOG_OUT_EVERYWHERE].map((name) =>
      screen.getByRole('button', { name, description: READING_REASON }).hasAttribute('disabled'),
    );
    expect(shownAtOnce).toStrictEqual([true, true]);
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);

    await user.click(await confirmationOf(LOG_OUT));
    expect(screen.getByRole('alertdialog', { name: 'Log out of this device?' })).toBeVisible();
    expect(thisDevice).not.toHaveBeenCalled();
    expect(allDevices).not.toHaveBeenCalled();
  });

  it('[IHM-08] [CL-IHM-10] sends the page with both logouts unavailable, so that none can end a session before its code has loaded', () => {
    const page = document.createElement('div');
    page.innerHTML = renderToString(
      <LogOutForms thisDevice={vi.fn<Action>()} allDevices={vi.fn<Action>()} />,
    );

    const buttons = within(page).getAllByRole('button');
    expect(
      buttons.map((button) => ({
        name: button.textContent,
        disabled: button.hasAttribute('disabled'),
      })),
    ).toStrictEqual([
      { name: LOG_OUT, disabled: true },
      { name: LOG_OUT_EVERYWHERE, disabled: true },
    ]);
    expect(within(page).getAllByText(READING_REASON)).toHaveLength(2);
  });

  it('[IHM-08] [CL-IHM-10] on a device whose drafts cannot be read, warns that a logout erases any draft it holds, and logs out once confirmed', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('indexedDB', {
      open: () => {
        throw new DOMException('The store cannot be opened.', 'InvalidStateError');
      },
    });
    const thisDevice = vi.fn<Action>().mockResolvedValue({});
    const allDevices = vi.fn<Action>().mockResolvedValue({});
    renderForms(thisDevice, allDevices);

    await user.click(await confirmationOf(LOG_OUT_EVERYWHERE));
    const warning = screen.getByRole('alertdialog', { name: 'Log out of all devices?' });
    expect(warning).toHaveAccessibleDescription(UNCHECKED_WARNING);
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    await user.click(within(warning).getByRole('button', { name: 'Erase any draft and log out' }));

    await waitFor(() => {
      expect(allDevices).toHaveBeenCalledOnce();
    });
    expect(thisDevice).not.toHaveBeenCalled();
  });

  it('[IHM-08] [CL-IHM-10] warns about a draft typed in another screen after the settings opened', async () => {
    const user = userEvent.setup();
    renderForms(vi.fn<Action>().mockResolvedValue({}));

    await typeUnsentDraft();
    await user.click(await confirmationOf(LOG_OUT));

    expect(screen.getByRole('alertdialog', { name: 'Log out of this device?' })).toBeVisible();
  });

  it('[IHM-08] says that a logout the server could not make left the owner logged in', async () => {
    const user = userEvent.setup();
    renderForms(vi.fn<Action>().mockResolvedValue({ message: NOT_DONE }));

    await user.click(await logOutButton(LOG_OUT));

    const summary = await screen.findByRole('alert', { name: 'You are still logged in' });
    expect(summary).toHaveTextContent(NOT_DONE);
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-08] [IHM-57] offline, both logouts are unavailable and say why, and send nothing', async () => {
    const user = userEvent.setup();
    setOnline(false);
    const thisDevice = vi.fn<Action>().mockResolvedValue({});
    const allDevices = vi.fn<Action>().mockResolvedValue({});
    renderForms(thisDevice, allDevices);

    const logOut = screen.getByRole('button', { name: LOG_OUT });
    const logOutEverywhere = screen.getByRole('button', { name: LOG_OUT_EVERYWHERE });
    expect(logOut).toHaveAccessibleDescription(OFFLINE_REASON);
    expect(logOutEverywhere).toHaveAccessibleDescription(OFFLINE_REASON);
    await user.click(logOut);
    await user.click(logOutEverywhere);

    expect(thisDevice).not.toHaveBeenCalled();
    expect(allDevices).not.toHaveBeenCalled();
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-08] [IHM-57] offline, the warning of a draft cannot open, and says why', async () => {
    const user = userEvent.setup();
    setOnline(false);
    await typeUnsentDraft();
    renderForms(vi.fn<Action>());

    const button = await confirmationOf(LOG_OUT);
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(OFFLINE_REASON);
    await user.click(button);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});
