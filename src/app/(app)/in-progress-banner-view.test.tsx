import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { InProgressBannerView } from './in-progress-banner-view';

import type { HideBannerState } from './in-progress-banner-actions';

// The action is proven with its own database in in-progress-banner-actions.test.ts: here,
// what the view shows of each answer it gives.
const { hideInProgressBannerAction } = vi.hoisted(() => ({
  hideInProgressBannerAction: vi.fn<() => Promise<HideBannerState>>(),
}));
vi.mock(import('./in-progress-banner-actions'), () => ({ hideInProgressBannerAction }));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const MESSAGE = 'Backtest in progress: Soren Vail — prompt copied 12 min ago';
const NOT_HIDDEN_NOW = 'The app cannot hide the banner right now: try again in a few minutes.';
const LOG_IN_AGAIN = '/log-in?next=%2F';

/** A stand-in for the address of the document, whose `replace` the view may call, until the test ends. */
function stubbedLocation() {
  const replace = vi.fn<(address: string) => void>();
  vi.stubGlobal('location', { replace });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  return replace;
}

describe('InProgressBannerView', () => {
  beforeEach(() => {
    hideInProgressBannerAction.mockReset().mockResolvedValue({});
  });

  it('[IHM-40] [IMP-01] says the banner’s message, links to the import of the request and offers "Later"', () => {
    render(<InProgressBannerView message={MESSAGE} pasteResultHref="/backtests/12/import" />);

    const banner = screen.getByRole('status');
    expect(banner).toHaveTextContent(MESSAGE);
    expect(within(banner).getByRole('link', { name: 'Paste result' })).toHaveAttribute(
      'href',
      '/backtests/12/import',
    );
    expect(within(banner).getByRole('button', { name: 'Later' })).toBeEnabled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('[IHM-40] sends "Later" to its action once, without version nor field', async () => {
    const user = userEvent.setup();
    render(<InProgressBannerView message={MESSAGE} pasteResultHref="/backtests/12/import" />);

    await user.click(screen.getByRole('button', { name: 'Later' }));

    await waitFor(() => {
      expect(hideInProgressBannerAction).toHaveBeenCalledOnce();
    });
    expect(hideInProgressBannerAction).toHaveBeenCalledWith({}, expect.any(FormData));
  });

  it('[IHM-40] tells the owner when the banner could not be hidden', async () => {
    const user = userEvent.setup();
    hideInProgressBannerAction.mockResolvedValue({ message: NOT_HIDDEN_NOW });
    render(<InProgressBannerView message={MESSAGE} pasteResultHref="/backtests/12/import" />);

    await user.click(screen.getByRole('button', { name: 'Later' }));

    expect(await screen.findByText(NOT_HIDDEN_NOW)).toBeVisible();
    expect(screen.getByRole('heading', { name: 'The banner was not hidden' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Later' })).toBeEnabled();
  });

  it('[CL-IHM-18] [IHM-40] shows the notice of a change made elsewhere with the setting as it now stands, and keeps "Later" to press again', async () => {
    const user = userEvent.setup();
    hideInProgressBannerAction.mockResolvedValue({
      currentVersion: 'Hidden since Mon 23 Nov 2026, 08:30',
    });
    render(<InProgressBannerView message={MESSAGE} pasteResultHref="/backtests/12/import" />);

    await user.click(screen.getByRole('button', { name: 'Later' }));

    const notice = await screen.findByRole('alert');
    expect(within(notice).getByRole('heading', { name: 'Changed elsewhere' })).toBeVisible();
    expect(notice).toHaveTextContent(
      'This changed on another device or in a scheduled task. Your input is kept below: compare it with the current version, then save again.',
    );
    expect(within(notice).getByRole('heading', { name: 'Current version' })).toBeVisible();
    expect(notice).toHaveTextContent('Hidden since Mon 23 Nov 2026, 08:30');
    expect(screen.getByRole('button', { name: 'Later' })).toBeEnabled();
  });

  it('[IHM-08] [IHM-40] loads the login page again as a new document when the session of the device has ended', async () => {
    const user = userEvent.setup();
    const replace = stubbedLocation();
    hideInProgressBannerAction.mockResolvedValue({ reloadAt: LOG_IN_AGAIN });
    render(<InProgressBannerView message={MESSAGE} pasteResultHref="/backtests/12/import" />);
    expect(replace).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Later' }));

    await waitFor(() => {
      expect(replace).toHaveBeenCalledExactlyOnceWith(LOG_IN_AGAIN);
    });
  });

  it('[IHM-61] [IHM-40] passes axe in each state', async () => {
    const user = userEvent.setup();
    hideInProgressBannerAction.mockResolvedValue({ message: NOT_HIDDEN_NOW });
    const { container } = render(
      <InProgressBannerView message={MESSAGE} pasteResultHref="/backtests/12/import" />,
    );
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);

    await user.click(screen.getByRole('button', { name: 'Later' }));
    await screen.findByText(NOT_HIDDEN_NOW);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);

    hideInProgressBannerAction.mockResolvedValue({ currentVersion: 'Not hidden' });
    await user.click(screen.getByRole('button', { name: 'Later' }));
    await screen.findByRole('alert');
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
