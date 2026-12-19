import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { RequestForm, UpdateForm } from './backtest-block-forms';

import type { BlockActionState, RequestUpdate } from './backtest-block-actions';

const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const PLAYER_ID = '5f0c6a3e-9b1d-4c2a-8e7f-1a2b3c4d5e6f';
const CHANGED: BlockActionState = {
  status: 'changed_elsewhere',
  message: 'This changed on another device or in a scheduled task.',
  current: { version: 4, facts: [['Status', 'To do']] },
};
const REFUSAL = 'The app could not do this now.';
const REFUSED: BlockActionState = { status: 'refused', message: REFUSAL };

async function violations(element: Element): Promise<readonly unknown[]> {
  const results = await axe.run(element, WCAG_22_AA);
  return results.violations;
}

/** A Server Action of the block, as a form calls it. */
type Action<T> = (
  target: T,
  previous: BlockActionState,
  formData: FormData,
) => Promise<BlockActionState>;

describe('the request of a backtest', () => {
  it('[BKT-01] [CL-BKT-05] sends the choice of "Redo" and keeps it when the action refuses', async () => {
    const user = userEvent.setup();
    const complete = 'Coverage is complete up to today. Redo the backtest instead?';
    const action = vi
      .fn<Action<string>>()
      .mockResolvedValue({ status: 'refused', message: complete });
    const { container } = render(<RequestForm action={action} playerId={PLAYER_ID} isProfiled />);
    const kind = screen.getByRole('radiogroup', { name: 'Kind' });

    await user.click(within(kind).getByRole('radio', { name: 'Redo' }));
    await user.click(screen.getByRole('button', { name: 'Request a backtest' }));

    expect(await screen.findByText(complete)).toBeVisible();
    expect(
      action.mock.calls.map(([target, , formData]) => [target, formData.get('kind')]),
    ).toStrictEqual([[PLAYER_ID, 'full_redo']]);
    expect(within(kind).getByRole('radio', { name: 'Redo' })).toBeChecked();
    expect(await violations(container)).toStrictEqual([]);
  });
});

describe('the update of the request to do', () => {
  it('[CL-IHM-18] [BKT-15] shows a request changed meanwhile, then updates it at the version it now has, also after a refusal for another reason', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action<RequestUpdate>>();
    action.mockResolvedValueOnce(CHANGED).mockResolvedValue(REFUSED);
    const { container } = render(
      <UpdateForm action={action} playerId={PLAYER_ID} requestId={5} version={3} />,
    );
    const update = screen.getByRole('button', { name: 'Update the request' });

    await user.click(update);
    expect(await screen.findByText('Current version')).toBeVisible();
    expect(await violations(container)).toStrictEqual([]);
    await user.click(update);
    expect(await screen.findByText(REFUSAL)).toBeVisible();
    await user.click(update);

    await waitFor(() => {
      expect(action).toHaveBeenCalledTimes(3);
    });
    expect(action.mock.calls.map(([target]) => target)).toStrictEqual([
      { playerId: PLAYER_ID, requestId: 5, expectedVersion: 3 },
      { playerId: PLAYER_ID, requestId: 5, expectedVersion: 4 },
      { playerId: PLAYER_ID, requestId: 5, expectedVersion: 4 },
    ]);
  });
});
