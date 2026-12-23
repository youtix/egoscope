import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { assertNoBettingWords } from '@/lib/wording';

import { ReopenGuide } from './reopen-guide';

import type { ReopenGuideProps } from './reopen-guide';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const SHOWING_REASON = 'The guide already shows on Home.';
const SHOWN_VERSION = 3;
const NEWER_VERSION = 5;
const REFRESHED_VERSION = 6;
const SAVED_VERSION = 4;
const REOPENED = 'The guide shows again on Home.';
const REOPEN = 'Reopen the guide';

function setUp(
  options: Readonly<{ isHidden?: boolean; reopen?: ReopenGuideProps['reopen'] }> = {},
) {
  const reopen = options.reopen ?? vi.fn<ReopenGuideProps['reopen']>().mockResolvedValue({});
  const screenOf = (isHidden: boolean, version: number) => (
    <ReopenGuide isHidden={isHidden} version={version} homeHref="/" reopen={reopen} />
  );
  const view = render(screenOf(options.isHidden ?? true, SHOWN_VERSION));
  // The screen as the server writes it again, which keeps the state of the form (IHM-04).
  const refreshed = (isHidden: boolean, version: number): void => {
    view.rerender(screenOf(isHidden, version));
  };
  return { reopen, refreshed };
}

/** A save that reopens the guide, at the version that follows the one shown. */
function reopening() {
  return vi
    .fn<ReopenGuideProps['reopen']>()
    .mockResolvedValue({ reopened: { version: SAVED_VERSION } });
}

/** A save that is first refused as changed elsewhere, then succeeds. */
function refusedOnce(isNowHidden: boolean) {
  return vi
    .fn<ReopenGuideProps['reopen']>()
    .mockResolvedValueOnce({ changed: { hidden: isNowHidden, version: NEWER_VERSION } })
    .mockResolvedValue({});
}

/** The identifiers of the accessibility rules that the page breaks. */
async function accessibilityViolations(): Promise<readonly string[]> {
  const results = await axe.run(document.body, WCAG_22_AA);
  return results.violations.map((violation) => violation.id);
}

/** Cuts the connection of the device, which the browser announces. */
function goOffline(): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  act(() => {
    globalThis.dispatchEvent(new Event('offline'));
  });
}

describe('ReopenGuide', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('[IHM-53] sends the version the screen showed when "Reopen the guide" is pressed', async () => {
    const user = userEvent.setup();
    const { reopen } = setUp();

    await user.click(screen.getByRole('button', { name: REOPEN }));

    await waitFor(() => {
      expect(reopen).toHaveBeenCalledExactlyOnceWith(SHOWN_VERSION);
    });
  });

  it('[IHM-53] says that the guide shows again on Home, with a link to Home, once it is reopened', async () => {
    const user = userEvent.setup();
    setUp({ reopen: reopening() });

    await user.click(screen.getByRole('button', { name: REOPEN }));

    expect(await screen.findByText(REOPENED)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Go to Home' })).toHaveAttribute('href', '/');
  });

  it('[IHM-53] disables "Reopen the guide" once it is reopened, before the screen is read again', async () => {
    const user = userEvent.setup();
    setUp({ reopen: reopening() });

    await user.click(screen.getByRole('button', { name: REOPEN }));
    await screen.findByText(REOPENED);

    const button = screen.getByRole('button', { name: REOPEN });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(SHOWING_REASON);
  });

  it('[IHM-53] keeps saying that the guide shows again when the screen reads the version that the save gave', async () => {
    const user = userEvent.setup();
    const { refreshed } = setUp({ reopen: reopening() });
    await user.click(screen.getByRole('button', { name: REOPEN }));
    await screen.findByText(REOPENED);

    refreshed(false, SAVED_VERSION);

    expect(screen.getByText(REOPENED)).toBeVisible();
    expect(screen.getByRole('button', { name: REOPEN })).toBeDisabled();
  });

  it('[IHM-53] no longer says that the guide shows again once the screen reads that it was hidden since', async () => {
    const user = userEvent.setup();
    const reopen = reopening();
    const { refreshed } = setUp({ reopen });
    await user.click(screen.getByRole('button', { name: REOPEN }));
    await screen.findByText(REOPENED);

    refreshed(true, REFRESHED_VERSION);

    expect(screen.queryByText(REOPENED)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Go to Home' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: REOPEN }));
    await waitFor(() => {
      expect(reopen).toHaveBeenCalledTimes(2);
    });
    expect(reopen).toHaveBeenNthCalledWith(2, REFRESHED_VERSION);
  });

  it('[IHM-53] shows no link to Home before the guide is reopened', () => {
    setUp();

    expect(screen.queryByRole('link', { name: 'Go to Home' })).not.toBeInTheDocument();
  });

  it('[IHM-53] disables "Reopen the guide" and says why while the guide shows, and sends nothing', async () => {
    const user = userEvent.setup();
    const { reopen } = setUp({ isHidden: false });

    await user.click(screen.getByRole('button', { name: REOPEN }));

    const button = screen.getByRole('button', { name: REOPEN });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(SHOWING_REASON);
    expect(reopen).not.toHaveBeenCalled();
  });

  it('[IHM-53] enables "Reopen the guide", with no reason, while the guide is hidden', () => {
    setUp({ isHidden: true });

    const button = screen.getByRole('button', { name: REOPEN });
    expect(button).toBeEnabled();
    expect(button).not.toHaveAccessibleDescription(SHOWING_REASON);
  });

  it('[IHM-58] offline, disables "Reopen the guide" with the offline reason instead of its own, and sends nothing', async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const { reopen } = setUp({ isHidden: false });
    goOffline();

    await user.click(screen.getByRole('button', { name: REOPEN }));

    const button = screen.getByRole('button', { name: REOPEN });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(OFFLINE_REASON);
    expect(reopen).not.toHaveBeenCalled();
  });

  it('[CL-IHM-18] shows the notice of a refused save with the guide as it now stands, accessibly', async () => {
    const user = userEvent.setup();
    setUp({
      reopen: vi
        .fn<ReopenGuideProps['reopen']>()
        .mockResolvedValue({ changed: { hidden: true, version: NEWER_VERSION } }),
    });

    await user.click(screen.getByRole('button', { name: REOPEN }));

    const notice = await screen.findByRole('alert');
    expect(within(notice).getByRole('heading', { name: 'Changed elsewhere' })).toBeVisible();
    expect(
      within(notice).getByText(
        'This changed on another device or in a scheduled task. Your input is kept below: compare it with the current version, then save again.',
      ),
    ).toBeVisible();
    expect(within(notice).getByRole('heading', { name: 'Current version' })).toBeVisible();
    expect(within(notice).getByText('The guide is hidden on every device.')).toBeVisible();
    expect(await accessibilityViolations()).toStrictEqual([]);
    assertNoBettingWords(document.body.textContent);
  });

  it('[CL-IHM-18] says that the guide is shown when another device reopened it meanwhile', async () => {
    const user = userEvent.setup();
    setUp({
      reopen: vi
        .fn<ReopenGuideProps['reopen']>()
        .mockResolvedValue({ changed: { hidden: false, version: NEWER_VERSION } }),
    });

    await user.click(screen.getByRole('button', { name: REOPEN }));

    expect(await screen.findByText('The guide is shown on every device.')).toBeVisible();
  });

  it('[CL-IHM-18] sends the version that a refusal gave the next time "Reopen the guide" is pressed', async () => {
    const user = userEvent.setup();
    const reopen = vi
      .fn<ReopenGuideProps['reopen']>()
      .mockResolvedValueOnce({ changed: { hidden: true, version: NEWER_VERSION } })
      .mockResolvedValue({ reopened: { version: REFRESHED_VERSION } });
    setUp({ reopen });
    await user.click(screen.getByRole('button', { name: REOPEN }));
    await screen.findByRole('alert');

    await user.click(screen.getByRole('button', { name: REOPEN }));

    await waitFor(() => {
      expect(reopen).toHaveBeenCalledTimes(2);
    });
    expect(reopen).toHaveBeenNthCalledWith(1, SHOWN_VERSION);
    expect(reopen).toHaveBeenNthCalledWith(2, NEWER_VERSION);
  });

  it('[IHM-53] says in the summary of the form that the guide was not reopened when the app cannot save', async () => {
    const user = userEvent.setup();
    setUp({
      reopen: vi.fn<ReopenGuideProps['reopen']>().mockResolvedValue({
        message: 'The app cannot reopen the guide right now: try again in a few minutes.',
      }),
    });

    await user.click(screen.getByRole('button', { name: REOPEN }));

    const summary = await screen.findByRole('alert');
    expect(within(summary).getByText('The guide was not reopened')).toBeVisible();
    expect(
      within(summary).getByText(
        'The app cannot reopen the guide right now: try again in a few minutes.',
      ),
    ).toBeVisible();
  });

  it('[IHM-53] disables "Reopen the guide" after a refusal that says the guide is shown, and its next press saves nothing', async () => {
    const user = userEvent.setup();
    const reopen = vi
      .fn<ReopenGuideProps['reopen']>()
      .mockResolvedValueOnce({ changed: { hidden: false, version: NEWER_VERSION } })
      .mockResolvedValue({ reopened: { version: REFRESHED_VERSION } });
    setUp({ reopen });
    await user.click(screen.getByRole('button', { name: REOPEN }));
    await screen.findByText('The guide is shown on every device.');

    const button = screen.getByRole('button', { name: REOPEN });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(SHOWING_REASON);
    await user.click(button);

    expect(reopen).toHaveBeenCalledExactlyOnceWith(SHOWN_VERSION);
    expect(screen.queryByText(REOPENED)).not.toBeInTheDocument();
  });

  it('[CL-IHM-18] drops a refusal that says the guide shows once the screen reads that it was hidden again', async () => {
    const user = userEvent.setup();
    const reopen = refusedOnce(false);
    const { refreshed } = setUp({ reopen });
    await user.click(screen.getByRole('button', { name: REOPEN }));
    await screen.findByText('The guide is shown on every device.');

    refreshed(true, REFRESHED_VERSION);

    const button = screen.getByRole('button', { name: REOPEN });
    expect(button).toBeEnabled();
    expect(button).not.toHaveAccessibleDescription(SHOWING_REASON);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.click(button);
    await waitFor(() => {
      expect(reopen).toHaveBeenCalledTimes(2);
    });
    expect(reopen).toHaveBeenNthCalledWith(2, REFRESHED_VERSION);
  });

  it('[CL-IHM-18] drops a refusal that says the guide is hidden once the screen reads that it shows again', async () => {
    const user = userEvent.setup();
    const reopen = refusedOnce(true);
    const { refreshed } = setUp({ reopen });
    await user.click(screen.getByRole('button', { name: REOPEN }));
    await screen.findByText('The guide is hidden on every device.');

    refreshed(false, REFRESHED_VERSION);

    const button = screen.getByRole('button', { name: REOPEN });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(SHOWING_REASON);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.click(button);
    expect(reopen).toHaveBeenCalledExactlyOnceWith(SHOWN_VERSION);
  });

  it('[CL-IHM-18] keeps the notice of a refusal when the screen reads the version that the refusal gave', async () => {
    const user = userEvent.setup();
    const { refreshed } = setUp({ reopen: refusedOnce(false) });
    await user.click(screen.getByRole('button', { name: REOPEN }));
    await screen.findByText('The guide is shown on every device.');

    refreshed(false, NEWER_VERSION);

    expect(screen.getByText('The guide is shown on every device.')).toBeVisible();
    expect(screen.getByRole('button', { name: REOPEN })).toBeDisabled();
  });

  it('[IHM-61] passes the accessibility rules and says no betting word with the button enabled', async () => {
    setUp({ isHidden: true });

    expect(await accessibilityViolations()).toStrictEqual([]);
    assertNoBettingWords(document.body.textContent);
  });

  it('[IHM-61] passes the accessibility rules and says no betting word with the button disabled and its reason', async () => {
    setUp({ isHidden: false });

    expect(await accessibilityViolations()).toStrictEqual([]);
    assertNoBettingWords(document.body.textContent);
  });

  it('[IHM-61] passes the accessibility rules and says no betting word offline', async () => {
    setUp({ isHidden: true });
    goOffline();

    expect(screen.getByRole('button', { name: REOPEN })).toHaveAccessibleDescription(
      OFFLINE_REASON,
    );
    expect(await accessibilityViolations()).toStrictEqual([]);
    assertNoBettingWords(document.body.textContent);
  });

  it('[IHM-61] passes the accessibility rules and says no betting word once the guide is reopened', async () => {
    const user = userEvent.setup();
    setUp({ reopen: reopening() });
    await user.click(screen.getByRole('button', { name: REOPEN }));
    await screen.findByText(REOPENED);

    expect(await accessibilityViolations()).toStrictEqual([]);
    assertNoBettingWords(document.body.textContent);
  });

  it('[IHM-61] passes the accessibility rules and says no betting word after a refusal that says the guide is shown', async () => {
    const user = userEvent.setup();
    setUp({
      reopen: vi
        .fn<ReopenGuideProps['reopen']>()
        .mockResolvedValue({ changed: { hidden: false, version: NEWER_VERSION } }),
    });
    await user.click(screen.getByRole('button', { name: REOPEN }));
    await screen.findByText('The guide is shown on every device.');

    expect(await accessibilityViolations()).toStrictEqual([]);
    assertNoBettingWords(document.body.textContent);
  });

  it('[IHM-61] passes the accessibility rules and says no betting word with the failure summary', async () => {
    const user = userEvent.setup();
    setUp({
      reopen: vi.fn<ReopenGuideProps['reopen']>().mockResolvedValue({
        message: 'The app cannot reopen the guide right now: try again in a few minutes.',
      }),
    });
    await user.click(screen.getByRole('button', { name: REOPEN }));
    await screen.findByText('The guide was not reopened');

    expect(await accessibilityViolations()).toStrictEqual([]);
    assertNoBettingWords(document.body.textContent);
  });
});
