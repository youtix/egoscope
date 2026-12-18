import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { StatusDialog } from './status-dialog';

import type { StatusState } from './status-fields';
import type { PlayerDetail } from '@/lib/players';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const PLAYER_NAME = 'Orrin Thistlewood';
const VERSION = 3;
const CURRENT: PlayerDetail = {
  id: '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b',
  displayName: PLAYER_NAME,
  currentTeamId: null,
  status: 'withdrawn',
  birthday: null,
  birthdayOrigin: null,
  addedAt: toEpochMs(Date.UTC(2026, 10, 2, 9)),
  pauseSuggestionDeclinedAt: null,
  rowVersion: VERSION + 1,
  variants: [],
};

type Action = (previous: StatusState, formData: FormData) => Promise<StatusState>;

const CHANGED_ELSEWHERE =
  'This changed on another device or in a scheduled task. Your input is kept below: compare it with the current version, then save again.';
const FULL_LIST =
  'The list already has 1 active player, the maximum: pause or withdraw an active player, or raise the maximum in the settings, knowing that more players use more quota.';

/** What the action received at each call: the state before it and the reason posted. */
function calls(action: ReturnType<typeof vi.fn<Action>>) {
  return action.mock.calls.map(([previous, formData]) => [previous, formData.get('reason')]);
}

/** Axe's violations on the whole document, popups included. */
async function violations() {
  const audit = await axe.run(document.body, WCAG_22_AA);
  return audit.violations;
}

/** An action that accepts every change. */
function accepting() {
  return vi
    .fn<Action>()
    .mockResolvedValue({ status: 'succeeded', message: 'Status changed', version: VERSION });
}

/** An action that finds the player changed elsewhere, withdrawn at his next version. */
function changedElsewhere() {
  return vi.fn<Action>().mockResolvedValue({
    status: 'changed_elsewhere',
    message: CHANGED_ELSEWHERE,
    current: CURRENT,
    version: CURRENT.rowVersion,
  });
}

/** Renders the dialog of `kind`, opens it, and gives the open dialog. */
async function openDialog(kind: 'pause' | 'withdraw' | 'reactivate', action: Action) {
  const user = userEvent.setup();
  render(<StatusDialog kind={kind} playerName={PLAYER_NAME} version={VERSION} action={action} />);
  await user.click(screen.getByRole('button'));
  return { user, dialog: await screen.findByRole('dialog') };
}

describe('StatusDialog', () => {
  beforeEach(() => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  });

  it('[JOU-27] [CL-JOU-12] [IHM-61] opens with the optional reason of the closed list, none chosen', async () => {
    const { dialog } = await openDialog('pause', accepting());

    const reason = within(dialog).getByRole('combobox', { name: 'Reason' });
    expect(reason).toHaveValue('');
    expect(reason).toHaveAccessibleDescription('Optional: choose the reason if one applies.');
    expect(
      within(reason)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toStrictEqual([
      'No reason',
      'Prolonged absence',
      'End of career',
      'Left the NBA',
      'Insufficient exposure',
      'Other',
    ]);
    expect(await violations()).toStrictEqual([]);
  });

  it('[JOU-27] [CL-JOU-12] sends the reason chosen with the version the page showed, and says the status changed', async () => {
    const action = accepting();
    const { user, dialog } = await openDialog('pause', action);

    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: 'Reason' }),
      'Insufficient exposure',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Confirm the pause' }));

    expect(await within(dialog).findByText('Status changed')).toBeVisible();
    expect(calls(action)).toStrictEqual([
      [{ status: 'idle', version: VERSION }, 'insufficient_exposure'],
    ]);
    expect(await violations()).toStrictEqual([]);
  });

  it.each([
    {
      kind: 'pause',
      title: 'Pause Orrin Thistlewood',
      description:
        'He leaves detection and alerts until you reactivate him; his data and open cases stay.',
      confirm: 'Confirm the pause',
    },
    {
      kind: 'withdraw',
      title: 'Withdraw Orrin Thistlewood',
      description:
        'He gets no more backtest requests, detection or alerts, and his request to do is canceled; his data stays, and his profiles are archived.',
      confirm: 'Confirm the withdrawal',
    },
    {
      kind: 'reactivate',
      title: 'Reactivate Orrin Thistlewood',
      description: 'He counts again among the active players, within the maximum in force.',
      confirm: 'Confirm the reactivation',
    },
  ] as const)(
    '[JOU-27] [JOU-19] [JOU-20] titles the $kind by the player, says what it does, confirms it by its own button, and closes without a change',
    async ({ kind, title, description, confirm }) => {
      const action = accepting();
      const { user, dialog } = await openDialog(kind, action);

      expect(dialog).toHaveAccessibleName(title);
      expect(dialog).toHaveAccessibleDescription(description);
      expect(within(dialog).getByRole('button', { name: confirm })).toBeVisible();
      await user.click(within(dialog).getByRole('button', { name: 'Keep his status' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });
      expect(action).not.toHaveBeenCalled();
    },
  );

  it('[JOU-05] shows a refusal in the summary and keeps the reason chosen', async () => {
    const action = vi
      .fn<Action>()
      .mockResolvedValue({
        status: 'failed',
        message: FULL_LIST,
        fieldErrors: {},
        version: VERSION,
      });
    const { user, dialog } = await openDialog('reactivate', action);
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Reason' }), 'Other');

    await user.click(within(dialog).getByRole('button', { name: 'Confirm the reactivation' }));

    await waitFor(() => {
      expect(within(dialog).getByRole('alert')).toHaveTextContent(`Status not changed${FULL_LIST}`);
    });
    expect(within(dialog).getByRole('combobox', { name: 'Reason' })).toHaveValue('other');
    expect(await violations()).toStrictEqual([]);
  });

  it('[CL-IHM-18] shows the player as he now stands and keeps the reason chosen', async () => {
    const { user, dialog } = await openDialog('withdraw', changedElsewhere());
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: 'Reason' }),
      'End of career',
    );

    await user.click(within(dialog).getByRole('button', { name: 'Confirm the withdrawal' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      `Changed elsewhere${CHANGED_ELSEWHERE}Current version`,
    );
    expect(
      within(dialog)
        .getAllByRole('definition')
        .map((value) => value.textContent),
    ).toStrictEqual([PLAYER_NAME, 'Withdrawn']);
    expect(within(dialog).getByRole('combobox', { name: 'Reason' })).toHaveValue('end_of_career');
    expect(await violations()).toStrictEqual([]);
  });

  it('[CL-IHM-18] sends the current version at the next submission', async () => {
    const action = changedElsewhere();
    const { user, dialog } = await openDialog('withdraw', action);
    const confirm = within(dialog).getByRole('button', { name: 'Confirm the withdrawal' });
    await user.click(confirm);
    expect(await within(dialog).findByText('Current version')).toBeVisible();

    await user.click(confirm);

    await waitFor(() => {
      expect(action).toHaveBeenCalledTimes(2);
    });
    expect(calls(action).map(([previous]) => previous)).toStrictEqual([
      { status: 'idle', version: VERSION },
      {
        status: 'changed_elsewhere',
        message: CHANGED_ELSEWHERE,
        current: CURRENT,
        version: CURRENT.rowVersion,
      },
    ]);
  });

  it('[IHM-58] [IHM-57] offline, keeps its confirmation disabled with the reason why, and sends nothing', async () => {
    const action = vi.fn<Action>();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => {
      globalThis.dispatchEvent(new Event('offline'));
    });
    const { user, dialog } = await openDialog('pause', action);
    const confirm = within(dialog).getByRole('button', { name: 'Confirm the pause' });

    await user.click(confirm);

    expect(confirm).toBeDisabled();
    expect(confirm).toHaveAccessibleDescription(OFFLINE_REASON);
    expect(action).not.toHaveBeenCalled();
    expect(await violations()).toStrictEqual([]);
  });
});
