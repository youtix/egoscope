import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FirstLaunchGuide } from './first-launch-guide';

import type { FirstLaunchGuideProps } from './first-launch-guide';
import type { GuideStep } from './first-launch-steps';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const SHOWN_VERSION = 3;
const NEWER_VERSION = 5;

const FIRST_LAUNCH_STEPS: readonly GuideStep[] = [
  {
    key: 'install-app',
    label: 'Install the app on your phone (optional)',
    done: null,
    access: { kind: 'open', href: '/help' },
  },
  {
    key: 'validate-type',
    label: 'Validate at least one event type',
    done: false,
    access: { kind: 'open', href: '/types' },
  },
  {
    key: 'add-player',
    label: 'Add at least one player',
    done: true,
    access: { kind: 'open', href: '/players/new' },
  },
  {
    key: 'request-backtest',
    label: 'Request a backtest and copy the prompt',
    done: false,
    access: { kind: 'inactive', reason: 'no validated type' },
  },
];

/** The device reporting whether it runs the app from its home screen, and the media query's listeners. */
function device(isStandalone: boolean) {
  const listeners = new Set<() => void>();
  const state = { isStandalone };
  vi.stubGlobal('matchMedia', (query: string) => ({
    media: query,
    get matches() {
      return query === '(display-mode: standalone)' && state.isStandalone;
    },
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  }));
  return {
    install: () => {
      state.isStandalone = true;
      act(() => {
        for (const listener of listeners) {
          listener();
        }
      });
    },
    listening: () => listeners.size,
  };
}

function setUp(hide = vi.fn<FirstLaunchGuideProps['hide']>().mockResolvedValue({})) {
  const view = render(
    <FirstLaunchGuide steps={FIRST_LAUNCH_STEPS} version={SHOWN_VERSION} hide={hide} />,
  );
  return { hide, ...view };
}

/** The list item of the step whose label holds `name`. */
function stepItem(name: string): HTMLElement {
  const item = screen
    .getAllByRole('listitem')
    .find((candidate) => candidate.textContent.includes(name));
  if (item === undefined) {
    throw new Error(`No step holds "${name}".`);
  }
  return item;
}

/** The identifiers of the accessibility rules that the page breaks. */
async function accessibilityViolations(): Promise<readonly string[]> {
  const results = await axe.run(document.body, WCAG_22_AA);
  return results.violations.map((violation) => violation.id);
}

describe('FirstLaunchGuide', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('[IHM-53] lists the steps in order with their states written, each open step a link to its screen', () => {
    device(false);
    setUp();

    const items = screen.getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toStrictEqual([
      'To doInstall the app on your phone (optional)',
      'To doValidate at least one event type',
      'DoneAdd at least one player',
      'To doRequest a backtest and copy the promptno validated type',
    ]);
    expect(screen.getByRole('link', { name: 'Validate at least one event type' })).toHaveAttribute(
      'href',
      '/types',
    );
    expect(screen.getByRole('link', { name: 'Add at least one player' })).toHaveAttribute(
      'href',
      '/players/new',
    );
    expect(
      screen.getByRole('link', { name: 'Install the app on your phone (optional)' }),
    ).toHaveAttribute('href', '/help');
  });

  it('[CA-IHM-13] makes the step that cannot be requested yet inactive and says "no validated type"', () => {
    device(false);
    setUp();

    const step = screen.getByRole('button', { name: 'Request a backtest and copy the prompt' });

    expect(step).toBeDisabled();
    expect(step).toHaveAccessibleDescription('no validated type');
    expect(
      screen.queryByRole('link', { name: 'Request a backtest and copy the prompt' }),
    ).not.toBeInTheDocument();
  });

  it('[IHM-53] checks the installation step when this device runs the app from its home screen', () => {
    device(true);
    setUp();

    expect(within(stepItem('Install the app')).getByText('Done')).toBeVisible();
  });

  it('[IHM-53] checks the installation step when the app becomes installed, and stops listening when it goes', () => {
    const phone = device(false);
    const { unmount } = setUp();
    expect(within(stepItem('Install the app')).getByText('To do')).toBeVisible();
    expect(phone.listening()).toBe(1);

    phone.install();

    expect(within(stepItem('Install the app')).getByText('Done')).toBeVisible();
    unmount();
    expect(phone.listening()).toBe(0);
  });

  it('[IHM-53] writes the installation step as to do in the page that the server sends, which knows nothing of the device', () => {
    device(true);

    const view = renderToString(
      <FirstLaunchGuide steps={FIRST_LAUNCH_STEPS} version={SHOWN_VERSION} hide={vi.fn()} />,
    );

    const sent = document.createElement('div');
    sent.innerHTML = view;
    const [install] = within(sent).getAllByRole('listitem');
    expect(install?.textContent).toContain('To do');
  });

  it('[IHM-53] leaves the other steps as the stored data say, whatever this device is', () => {
    device(true);
    setUp();

    expect(within(stepItem('Validate at least one')).getByText('To do')).toBeVisible();
    expect(within(stepItem('Add at least one')).getByText('Done')).toBeVisible();
  });

  it('[IHM-53] sends "Hide the guide" with the version of the settings that the screen showed', async () => {
    const user = userEvent.setup();
    device(false);
    const { hide } = setUp();

    await user.click(screen.getByRole('button', { name: 'Hide the guide' }));

    await waitFor(() => {
      expect(hide).toHaveBeenCalledOnce();
    });
    expect(hide).toHaveBeenCalledWith(SHOWN_VERSION);
  });

  it('[CL-IHM-18] shows the notice of a refused save with the guide as it now stands, accessibly', async () => {
    const user = userEvent.setup();
    device(false);
    setUp(
      vi
        .fn<FirstLaunchGuideProps['hide']>()
        .mockResolvedValue({ changed: { hidden: false, version: NEWER_VERSION } }),
    );

    await user.click(screen.getByRole('button', { name: 'Hide the guide' }));

    const notice = await screen.findByRole('alert');
    expect(within(notice).getByRole('heading', { name: 'Changed elsewhere' })).toBeVisible();
    expect(
      within(notice).getByText(
        'This changed on another device or in a scheduled task. Your input is kept below: compare it with the current version, then save again.',
      ),
    ).toBeVisible();
    expect(within(notice).getByRole('heading', { name: 'Current version' })).toBeVisible();
    expect(within(notice).getByText('The guide is shown on every device.')).toBeVisible();
    expect(await accessibilityViolations()).toStrictEqual([]);
  });

  it('[CL-IHM-18] sends the version that a refusal gave the next time "Hide the guide" is pressed', async () => {
    const user = userEvent.setup();
    device(false);
    const hide = vi
      .fn<FirstLaunchGuideProps['hide']>()
      .mockResolvedValueOnce({ changed: { hidden: false, version: NEWER_VERSION } })
      .mockResolvedValue({});
    setUp(hide);
    await user.click(screen.getByRole('button', { name: 'Hide the guide' }));
    await screen.findByRole('alert');

    await user.click(screen.getByRole('button', { name: 'Hide the guide' }));

    await waitFor(() => {
      expect(hide).toHaveBeenCalledTimes(2);
    });
    expect(hide).toHaveBeenNthCalledWith(1, SHOWN_VERSION);
    expect(hide).toHaveBeenNthCalledWith(2, NEWER_VERSION);
  });

  it('[CL-IHM-18] says that the guide is hidden when another device hid it meanwhile', async () => {
    const user = userEvent.setup();
    device(false);
    setUp(
      vi
        .fn<FirstLaunchGuideProps['hide']>()
        .mockResolvedValue({ changed: { hidden: true, version: NEWER_VERSION } }),
    );

    await user.click(screen.getByRole('button', { name: 'Hide the guide' }));

    expect(await screen.findByText('The guide is hidden on every device.')).toBeVisible();
  });

  it('[IHM-53] says in the summary of the form that the guide was not hidden when the app cannot save', async () => {
    const user = userEvent.setup();
    device(false);
    setUp(
      vi.fn<FirstLaunchGuideProps['hide']>().mockResolvedValue({
        message: 'The app cannot hide the guide right now: try again in a few minutes.',
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Hide the guide' }));

    const summary = await screen.findByRole('alert');
    expect(within(summary).getByText('The guide was not hidden')).toBeVisible();
    expect(
      within(summary).getByText(
        'The app cannot hide the guide right now: try again in a few minutes.',
      ),
    ).toBeVisible();
  });

  it('[IHM-58] offline, disables "Hide the guide" and says why, and sends nothing', async () => {
    const user = userEvent.setup();
    device(false);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const { hide } = setUp();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => {
      globalThis.dispatchEvent(new Event('offline'));
    });

    await user.click(screen.getByRole('button', { name: 'Hide the guide' }));

    expect(screen.getByRole('button', { name: 'Hide the guide' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Hide the guide' })).toHaveAccessibleDescription(
      OFFLINE_REASON,
    );
    expect(hide).not.toHaveBeenCalled();
  });

  it('[IHM-61] passes the accessibility rules with its steps', async () => {
    device(false);
    setUp();

    expect(await accessibilityViolations()).toStrictEqual([]);
  });
});
