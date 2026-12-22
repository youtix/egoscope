import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { IDBFactory } from 'fake-indexeddb';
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
const LOG_IN_AGAIN = '/log-in?next=%2F';
const WARNING =
  'This device holds a draft that has not reached the server yet: logging out erases it. Drafts already on the server stay retrievable from their request.';
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const NOT_DONE = 'The app cannot log you out right now: try again in a few minutes.';
const SCREENS = 'egoscope-screens';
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

/** The device's cache storage, holding the copy of a screen. */
function deviceCaches() {
  const stores = new Set([SCREENS]);
  vi.stubGlobal('caches', {
    delete: async (name: string) => {
      await Promise.resolve();
      return stores.delete(name);
    },
  });
  return { names: () => [...stores] };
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

/** Waits until the button `name` opens a confirmation: the device has read its drafts. */
async function confirmationOf(name: string): Promise<HTMLElement> {
  await waitFor(() => {
    expect(screen.getByRole('button', { name })).toHaveAttribute('aria-haspopup', 'dialog');
  });
  return screen.getByRole('button', { name });
}

/** A stand-in for the address of the document, whose `replace` the form calls, until the test ends. */
function stubbedLocation() {
  const replace = vi.fn<(address: string) => void>();
  vi.stubGlobal('location', { replace });
  return replace;
}

describe('the logouts of the account settings', () => {
  beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    setOnline(true);
    localStorage.clear();
    sessionStorage.clear();
  });

  it('[IHM-08] [TRV-62] without a draft on the device, ends at once the sessions of the logout chosen, each by its own action', async () => {
    const user = userEvent.setup();
    stubbedLocation();
    const thisDevice = vi.fn<Action>().mockResolvedValue({});
    const allDevices = vi.fn<Action>().mockResolvedValue({});
    renderForms(thisDevice, allDevices);

    await user.click(screen.getByRole('button', { name: LOG_OUT }));
    await waitFor(() => {
      expect(thisDevice).toHaveBeenCalledOnce();
    });
    await user.click(screen.getByRole('button', { name: LOG_OUT_EVERYWHERE }));
    await waitFor(() => {
      expect(allDevices).toHaveBeenCalledOnce();
    });

    expect(thisDevice).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-08] [CL-IHM-10] warns before a logout that a draft not yet sent would be erased and that one on the server stays retrievable, and sends nothing on Stay logged in', async () => {
    const user = userEvent.setup();
    stubbedLocation();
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

  it('[IHM-08] [CL-IHM-10] warns about a draft typed in another screen after the settings opened', async () => {
    const user = userEvent.setup();
    renderForms(vi.fn<Action>().mockResolvedValue({}));

    await typeUnsentDraft();
    await user.click(await confirmationOf(LOG_OUT));

    expect(screen.getByRole('alertdialog', { name: 'Log out of this device?' })).toBeVisible();
  });

  it('[IHM-08] [DSN-33] [CL-IHM-06] [CL-IHM-10] once the session has ended, erases the copies of screens, the drafts and the storage of the device, then opens the login page as a new document', async () => {
    const user = userEvent.setup();
    const device = deviceCaches();
    await typeUnsentDraft();
    localStorage.setItem('egoscope.last-screen', '{"path":"/players","scrollY":0}');
    sessionStorage.setItem('egoscope.last-screen', '{"path":"/players","scrollY":0}');
    const replace = stubbedLocation();
    const heldAtReload: unknown[] = [];
    replace.mockImplementation(() => {
      heldAtReload.push(device.names(), localStorage.length, sessionStorage.length);
    });
    renderForms(vi.fn<Action>().mockResolvedValue({ reloadAt: LOG_IN_AGAIN }));

    await user.click(await confirmationOf(LOG_OUT));
    await user.click(screen.getByRole('button', { name: 'Erase the draft and log out' }));

    await waitFor(() => {
      expect(replace.mock.calls).toStrictEqual([[LOG_IN_AGAIN]]);
    });
    expect(heldAtReload).toStrictEqual([[], 0, 0]);
    await expect(hasUnsentDeviceDrafts()).resolves.toBe(false);
  });

  it('[IHM-08] says that a logout the server could not make left the owner logged in, and erases nothing', async () => {
    const user = userEvent.setup();
    const device = deviceCaches();
    localStorage.setItem('egoscope.last-screen', '{"path":"/players","scrollY":0}');
    const replace = stubbedLocation();
    renderForms(vi.fn<Action>().mockResolvedValue({ message: NOT_DONE }));

    await user.click(screen.getByRole('button', { name: LOG_OUT }));

    const summary = await screen.findByRole('alert', { name: 'You are still logged in' });
    expect(summary).toHaveTextContent(NOT_DONE);
    expect(replace).not.toHaveBeenCalled();
    expect(device.names()).toStrictEqual([SCREENS]);
    expect(localStorage).toHaveLength(1);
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
