import { act, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { DeclineForm, HideForm } from './todo-list-forms';

import type { DeclineState, HideState } from './todo-list-actions';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const IDLE = { status: 'idle' } as const;
const VERSION = 3;
const NOT_HIDDEN = 'The app cannot hide this incident right now: try again in a few minutes.';
const NOT_RECORDED = 'The app cannot record your answer right now: try again in a few minutes.';
const CHANGED: DeclineState = {
  status: 'changed_elsewhere',
  message:
    'This changed on another device or in a scheduled task. Your input is kept below: compare it with the current version, then save again.',
  current: {
    version: 5,
    suggestion: 'Suggest pausing Dario Castell',
    status: 'Active',
    isSuggested: true,
  },
};

/** The device losing or finding its connection, as the browser says it. */
function connection(isOnline: boolean): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(isOnline);
  act(() => {
    globalThis.dispatchEvent(new Event(isOnline ? 'online' : 'offline'));
  });
}

/** The WCAG 2.2 AA violations of `element`. */
async function violations(element: Element): Promise<readonly unknown[]> {
  const results = await axe.run(element, WCAG_22_AA);
  return results.violations;
}

describe('"Hide" on an incident of the to-do list', () => {
  it('[IHM-20] [CL-IHM-20] calls the action of its incident once per press, and shows nothing once it is done', async () => {
    const user = userEvent.setup();
    const hide = vi.fn<() => Promise<HideState>>().mockResolvedValue(IDLE);
    const { container } = render(<HideForm action={hide} />);

    await user.click(screen.getByRole('button', { name: 'Hide' }));

    expect(hide).toHaveBeenCalledOnce();
    expect(screen.queryByText('The incident was not hidden')).not.toBeInTheDocument();
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[IHM-20] says why the incident was not hidden, so that the owner tries again', async () => {
    const user = userEvent.setup();
    const hide = vi.fn<() => Promise<HideState>>().mockResolvedValue({
      status: 'failed',
      message: NOT_HIDDEN,
      fieldErrors: {},
    });
    const { container } = render(<HideForm action={hide} />);

    await user.click(screen.getByRole('button', { name: 'Hide' }));

    expect(await screen.findByText('The incident was not hidden')).toBeVisible();
    expect(screen.getByText(NOT_HIDDEN)).toBeVisible();
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[IHM-20] [IHM-58] is disabled offline, with the reason', async () => {
    const hide = vi.fn<() => Promise<HideState>>();
    const { container } = render(<HideForm action={hide} />);

    connection(false);

    const button = screen.getByRole('button', { name: 'Hide' });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(OFFLINE_REASON);
    await expect(violations(container)).resolves.toStrictEqual([]);
    connection(true);
  });
});

describe('"Not now" on a pause suggestion of the to-do list', () => {
  it('[JOU-22] [CL-IHM-18] sends the version that Home showed', async () => {
    const user = userEvent.setup();
    const decline = vi.fn<(version: number) => Promise<DeclineState>>().mockResolvedValue(IDLE);
    const { container } = render(<DeclineForm action={decline} version={VERSION} />);

    await user.click(screen.getByRole('button', { name: 'Not now' }));

    expect(decline.mock.calls).toStrictEqual([[VERSION]]);
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[JOU-22] [CL-IHM-18] shows the player as he now stands after a stale press', async () => {
    const user = userEvent.setup();
    const decline = vi.fn<(version: number) => Promise<DeclineState>>().mockResolvedValue(CHANGED);
    const view = render(<DeclineForm action={decline} version={VERSION} />);

    await user.click(screen.getByRole('button', { name: 'Not now' }));

    const notice = await screen.findByText('Changed elsewhere');
    expect(notice).toBeVisible();
    expect(screen.getByText(CHANGED.message)).toBeVisible();
    expect(screen.getByRole('definition')).toHaveTextContent('Active');
    expect(screen.getByText('Suggest pausing Dario Castell')).toBeVisible();
    await expect(violations(view.container)).resolves.toStrictEqual([]);
  });

  it('[JOU-22] [CL-IHM-18] sends, after a stale press, the current version of the player, or a later one that Home shows since', async () => {
    const user = userEvent.setup();
    const decline = vi
      .fn<(version: number) => Promise<DeclineState>>()
      .mockResolvedValueOnce(CHANGED)
      .mockResolvedValueOnce(CHANGED)
      .mockResolvedValue(IDLE);
    const view = render(<DeclineForm action={decline} version={VERSION} />);

    await user.click(screen.getByRole('button', { name: 'Not now' }));
    await screen.findByText('Changed elsewhere');
    await user.click(screen.getByRole('button', { name: 'Not now' }));
    view.rerender(<DeclineForm action={decline} version={7} />);
    await user.click(screen.getByRole('button', { name: 'Not now' }));

    expect(decline.mock.calls).toStrictEqual([[VERSION], [5], [7]]);
  });

  it('[JOU-22] [CL-IHM-18] offers no second press once the notice says the pause is no longer suggested', async () => {
    const user = userEvent.setup();
    const answered: DeclineState = {
      ...CHANGED,
      current: {
        version: 5,
        suggestion: 'Pausing Dario Castell is no longer suggested',
        status: 'Active',
        isSuggested: false,
      },
    };
    const decline = vi.fn<(version: number) => Promise<DeclineState>>().mockResolvedValue(answered);
    const { container } = render(<DeclineForm action={decline} version={VERSION} />);

    await user.click(screen.getByRole('button', { name: 'Not now' }));

    expect(await screen.findByText('Pausing Dario Castell is no longer suggested')).toBeVisible();
    expect(screen.getByRole('definition')).toHaveTextContent('Active');
    expect(screen.queryByRole('button', { name: 'Not now' })).not.toBeInTheDocument();
    expect(decline.mock.calls).toStrictEqual([[VERSION]]);
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[JOU-22] says why the answer was not recorded', async () => {
    const user = userEvent.setup();
    const decline = vi.fn<(version: number) => Promise<DeclineState>>().mockResolvedValue({
      status: 'failed',
      message: NOT_RECORDED,
      fieldErrors: {},
    });
    const { container } = render(<DeclineForm action={decline} version={VERSION} />);

    await user.click(screen.getByRole('button', { name: 'Not now' }));

    expect(await screen.findByText('Your answer was not recorded')).toBeVisible();
    expect(screen.getByText(NOT_RECORDED)).toBeVisible();
    expect(screen.queryByText('Changed elsewhere')).not.toBeInTheDocument();
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[JOU-22] [IHM-58] is disabled offline, with the reason', () => {
    const decline = vi.fn<(version: number) => Promise<DeclineState>>();
    render(<DeclineForm action={decline} version={VERSION} />);

    connection(false);

    const button = screen.getByRole('button', { name: 'Not now' });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(OFFLINE_REASON);
    connection(true);
  });
});
