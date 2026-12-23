import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { RejectDecision, ReopenDecision, WithdrawDecision } from './decision-dialogs';

import type { DecisionState, DecisionTarget } from './decision-run';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const TYPE_ID = 'sideline-dispute';
const VERSION = 3;
const REASONS = [
  { value: 'not_clean', label: 'Not clean' },
  { value: 'not_datable', label: 'Not datable' },
  { value: 'duplicate_of_existing_type', label: 'Duplicate of an existing type' },
  { value: 'out_of_scope', label: 'Out of scope' },
  { value: 'other', label: 'Other' },
] as const;
const IDLE: DecisionState = { status: 'idle' };
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const CHANGED_MESSAGE = 'This changed on another device or in a scheduled task.';
const CHANGED: DecisionState = {
  status: 'changed_elsewhere',
  message: CHANGED_MESSAGE,
  current: {
    version: 5,
    facts: [
      ['Status', 'Proposed'],
      ['Name', 'Sideline dispute'],
    ],
  },
};

/** An action that answers each attempt with the next of `answers`, and what it received. */
function actionOf(answers: readonly DecisionState[]) {
  const sent: { target: DecisionTarget; fields: readonly (readonly [string, string])[] }[] = [];
  const action = vi.fn(async (target: DecisionTarget, data: FormData) => {
    const fields = [...data].map(
      ([name, value]) => [name, typeof value === 'string' ? value : value.name] as const,
    );
    sent.push({ target, fields });
    await Promise.resolve();
    return answers[sent.length - 1] ?? IDLE;
  });
  return { action, sent };
}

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

/** The rejection of a proposal, with sources or not, answering with `answers`. */
function rejection(hasSources: boolean, answers: readonly DecisionState[] = []) {
  const { action, sent } = actionOf(answers);
  const at = (version: number) => (
    <RejectDecision
      typeId={TYPE_ID}
      version={version}
      reasons={REASONS}
      hasSources={hasSources}
      action={action}
    />
  );
  const view = render(at(VERSION));
  return { ...view, sent, readAgainAt: (version: number) => view.rerender(at(version)) };
}

/** Chooses `reason`, then confirms the rejection, once or, for a proposal with sources, twice. */
async function reject(
  user: ReturnType<typeof userEvent.setup>,
  reason: string,
  isAskedTwice: boolean,
) {
  await user.click(screen.getByRole('radio', { name: reason }));
  await user.click(screen.getByRole('button', { name: 'Reject this proposal' }));
  const first = await screen.findByRole('alertdialog', { name: 'Reject this proposal?' });
  await user.click(within(first).getByRole('button', { name: 'Reject the proposal' }));
  if (!isAskedTwice) {
    return;
  }
  const second = await screen.findByRole('alertdialog', {
    name: 'Erase its illustration sources?',
  });
  await user.click(within(second).getByRole('button', { name: 'Reject and erase the sources' }));
}

describe('RejectDecision', () => {
  it('[TAX-13] asks for a reason of the closed list, in its order, and an optional comment', async () => {
    const { container } = rejection(false);
    const reasons = screen.getByRole('radiogroup', { name: /^Reason for the rejection/u });

    expect(
      within(reasons)
        .getAllByRole('radio')
        .map((radio) => [radio.getAttribute('value'), radio.getAttribute('name')]),
    ).toStrictEqual(REASONS.map(({ value }) => [value, 'reason']));
    expect(screen.getByRole('textbox', { name: 'Comment' })).toHaveAccessibleDescription(
      'Optional: a short note on why the proposal is rejected.',
    );
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[TAX-13] [TAX-14] asks once for a proposal without sources, saying what follows, and sends nothing when the owner keeps it', async () => {
    const user = userEvent.setup();
    const { sent } = rejection(false);

    await user.click(screen.getByRole('button', { name: 'Reject this proposal' }));
    const question = await screen.findByRole('alertdialog', { name: 'Reject this proposal?' });

    expect(question).toHaveAccessibleDescription(
      'It becomes a rejected type with its reason and comment, and is not proposed again. You can reopen it later.',
    );
    await expect(violations(document.body)).resolves.toStrictEqual([]);
    await user.click(within(question).getByRole('button', { name: 'Keep the proposal' }));

    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(sent).toStrictEqual([]);
  });

  it('[TAX-13] [CL-TAX-11] sends the reason, the comment and the version that the page showed once the owner confirms, and says the proposal is rejected', async () => {
    const user = userEvent.setup();
    const { sent } = rejection(false, [{ status: 'succeeded', message: 'Proposal rejected' }]);

    await user.type(screen.getByRole('textbox', { name: 'Comment' }), 'Same as the media storm.');
    await reject(user, 'Duplicate of an existing type', false);

    expect(await screen.findByText('Proposal rejected')).toBeVisible();
    expect(sent).toStrictEqual([
      {
        target: { typeId: TYPE_ID, expectedVersion: VERSION },
        fields: [
          ['reason', 'duplicate_of_existing_type'],
          ['comment', 'Same as the media storm.'],
        ],
      },
    ]);
  });

  it('[CL-TAX-16] asks a second time for a proposal with sources, saying they cannot be brought back, and sends nothing before', async () => {
    const user = userEvent.setup();
    const { sent } = rejection(true);

    await user.click(screen.getByRole('radio', { name: 'Not datable' }));
    await user.click(screen.getByRole('button', { name: 'Reject this proposal' }));
    const first = await screen.findByRole('alertdialog', { name: 'Reject this proposal?' });
    await user.click(within(first).getByRole('button', { name: 'Reject the proposal' }));

    expect(
      await screen.findByRole('alertdialog', { name: 'Erase its illustration sources?' }),
    ).toHaveAccessibleDescription(
      'Rejecting the proposal erases its illustration sources, and they cannot be brought back, even if you reopen it.',
    );
    expect(sent).toStrictEqual([]);
    await expect(violations(document.body)).resolves.toStrictEqual([]);
  });

  it('[CL-TAX-16] rejects a proposal with sources once both questions are agreed to', async () => {
    const user = userEvent.setup();
    const { sent } = rejection(true);

    await reject(user, 'Not datable', true);

    await waitFor(() => {
      expect(sent).toMatchObject([
        {
          fields: [
            ['reason', 'not_datable'],
            ['comment', ''],
          ],
        },
      ]);
    });
  });

  it('[TAX-13] [CL-IHM-19] shows a refusal of the comment beside it and keeps the owner input', async () => {
    const user = userEvent.setup();
    const message = 'The comment contains a quotation mark ("): remove it.';
    const { container } = rejection(false, [
      { status: 'failed', message, fieldErrors: { comment: [message] } },
    ]);
    const comment = screen.getByRole('textbox', { name: 'Comment' });

    await user.type(comment, 'It says "never".');
    await reject(user, 'Other', false);

    await waitFor(() => {
      expect(comment).toHaveAccessibleDescription(/contains a quotation mark \("\): remove it\./u);
    });
    expect(comment).toHaveValue('It says "never".');
    expect(screen.getByRole('radio', { name: 'Other' })).toBeChecked();
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[TAX-10] shows a refusal that no field explains in the summary', async () => {
    const user = userEvent.setup();
    const message =
      'This type is no longer a proposal (its status is now Rejected): reload the screen to see it.';
    rejection(false, [{ status: 'failed', message, fieldErrors: {} }]);

    await reject(user, 'Other', false);

    expect(await screen.findByText(message)).toBeVisible();
    expect(screen.getByText('The proposal was not rejected')).toBeVisible();
  });

  it('[CL-IHM-18] shows the type as it now stands, then sends its version, or the page version when the page shows a later one', async () => {
    const user = userEvent.setup();
    const { container, sent, readAgainAt } = rejection(false, [CHANGED, CHANGED, CHANGED]);

    await reject(user, 'Other', false);
    expect(await screen.findByText('Changed elsewhere')).toBeVisible();
    expect(
      [CHANGED_MESSAGE, 'Current version'].map((text) => screen.getByText(text).textContent),
    ).toStrictEqual([CHANGED_MESSAGE, 'Current version']);
    expect(screen.getAllByRole('definition').map((value) => value.textContent)).toStrictEqual([
      'Proposed',
      'Sideline dispute',
    ]);
    await expect(violations(container)).resolves.toStrictEqual([]);

    await reject(user, 'Other', false);
    readAgainAt(7);
    await reject(user, 'Other', false);

    await waitFor(() => {
      expect(sent.map(({ target }) => target.expectedVersion)).toStrictEqual([VERSION, 5, 7]);
    });
  });

  it('[IHM-57] [IHM-58] offline, the rejection is unavailable and says why', () => {
    rejection(false);
    connection(false);

    expect(screen.getByRole('button', { name: 'Reject this proposal' })).toBeDisabled();
    expect(screen.getByText(OFFLINE_REASON)).toBeVisible();

    connection(true);

    expect(screen.getByRole('button', { name: 'Reject this proposal' })).toBeEnabled();
  });
});

describe('ReopenDecision', () => {
  it('[TAX-14] reopens the type at the version that the page showed, saying what follows', async () => {
    const user = userEvent.setup();
    const { action, sent } = actionOf([
      { status: 'succeeded', message: 'Type reopened as a proposal' },
    ]);
    const { container } = render(
      <ReopenDecision typeId={TYPE_ID} version={VERSION} action={action} />,
    );

    expect(
      screen.getByText(
        'It becomes a proposal again, with the sheet it had and without its rejection reason.',
      ),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Reopen this type' }));

    expect(await screen.findByText('Type reopened as a proposal')).toBeVisible();
    expect(sent).toStrictEqual([
      { target: { typeId: TYPE_ID, expectedVersion: VERSION }, fields: [] },
    ]);
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[IHM-57] offline, reopening is unavailable and says why', () => {
    const { action } = actionOf([]);
    render(<ReopenDecision typeId={TYPE_ID} version={VERSION} action={action} />);
    connection(false);

    expect(screen.getByRole('button', { name: 'Reopen this type' })).toBeDisabled();
    expect(screen.getByText(OFFLINE_REASON)).toBeVisible();
    connection(true);
  });
});

describe('WithdrawDecision', () => {
  it('[TAX-31] [SEN-19] asks for the reason, required, saying what the withdrawal keeps, and sends it with the version that the page showed', async () => {
    const user = userEvent.setup();
    const { action, sent } = actionOf([{ status: 'succeeded', message: 'Type withdrawn' }]);
    const { container } = render(
      <WithdrawDecision typeId={TYPE_ID} version={VERSION} action={action} />,
    );
    const reason = screen.getByRole('textbox', { name: /^Reason for the withdrawal/u });

    expect(reason).toHaveAccessibleDescription(
      'Its events and cases are kept, and its profiles and trend stay readable, marked archived.',
    );
    await expect(violations(container)).resolves.toStrictEqual([]);
    await user.type(reason, 'Covered by the media storm.');
    await user.click(screen.getByRole('button', { name: 'Withdraw this type' }));

    expect(await screen.findByText('Type withdrawn')).toBeVisible();
    expect(sent).toStrictEqual([
      {
        target: { typeId: TYPE_ID, expectedVersion: VERSION },
        fields: [['reason', 'Covered by the media storm.']],
      },
    ]);
  });

  it('[CL-TAX-11] shows a missing reason beside its field', async () => {
    const user = userEvent.setup();
    const message = 'Type the reason for the withdrawal.';
    const { action } = actionOf([
      { status: 'failed', message, fieldErrors: { reason: [message] } },
    ]);
    const { container } = render(
      <WithdrawDecision typeId={TYPE_ID} version={VERSION} action={action} />,
    );
    const reason = screen.getByRole('textbox', { name: /^Reason for the withdrawal/u });

    await user.click(screen.getByRole('button', { name: 'Withdraw this type' }));

    await waitFor(() => {
      expect(reason).toHaveAccessibleDescription(/Type the reason for the withdrawal\./u);
    });
    expect(screen.getByText('The type was not withdrawn')).toBeVisible();
    await expect(violations(container)).resolves.toStrictEqual([]);
  });
});
