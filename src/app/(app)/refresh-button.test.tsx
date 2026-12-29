import { act, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RefreshButton } from './refresh-button';

const refresh = vi.hoisted(() => vi.fn<() => void>());
vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  useRouter: () => ({
    refresh,
    back: vi.fn(),
    forward: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
    bfcacheId: 'home',
  }),
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';

const button = () => screen.getByRole('button', { name: 'Refresh Home' });

describe('RefreshButton', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    refresh.mockClear();
  });

  it('[IHM-19] [IHM-04] reads Home again once per press, and never before one', async () => {
    const user = userEvent.setup();
    const { container } = render(<RefreshButton />);

    expect(refresh).not.toHaveBeenCalled();

    await user.click(button());

    expect(refresh).toHaveBeenCalledOnce();

    await user.click(button());

    expect(refresh).toHaveBeenCalledTimes(2);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-58] is unavailable offline and says why, until the device is online again', async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    render(<RefreshButton />);

    expect(button()).toBeDisabled();
    expect(button()).toHaveAccessibleDescription(OFFLINE_REASON);

    await user.click(button());

    expect(refresh).not.toHaveBeenCalled();

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    act(() => {
      globalThis.dispatchEvent(new Event('online'));
    });

    expect(button()).toBeEnabled();
    expect(button()).toHaveAccessibleDescription('');
  });
});
