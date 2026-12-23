import { act, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { definition } from '@/lib/wording';

import { ChoiceForm } from './choice-form';

import type { ChoiceState } from './merge-fields';
import type { Mock } from 'vitest';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

const CANDIDATES = [
  { id: 'public-feud', name: 'Public feud' },
  { id: 'locker-room-rift', name: 'Locker room rift' },
  { id: 'contract-standoff', name: 'Contract standoff' },
];
const NAMES = CANDIDATES.map((type) => type.name);
const CHOOSE = 'Choose these types';
const SUMMARY_TITLE = 'These types cannot be merged';
const TOO_FEW = 'Choose two types or more to merge.';
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';

type Action = (previous: ChoiceState, formData: FormData) => Promise<ChoiceState>;

/** The fields that each call of `action` sent, in their order. */
const sent = (action: Mock<Action>) => action.mock.calls.map(([, formData]) => [...formData]);

/** The form over the three candidates, with what it ticks and says at first. */
function renderForm(
  action: Action,
  {
    ticked = [],
    survivor,
    message,
  }: Partial<{
    ticked: readonly string[];
    survivor: string;
    message: string;
  }> = {},
): ReturnType<typeof render> {
  return render(
    <ChoiceForm
      action={action}
      candidates={CANDIDATES}
      ticked={ticked}
      survivor={survivor}
      message={message}
    />,
  );
}

/** The names of the boxes that are ticked, and the value of the surviving type chosen. */
const ticked = () => ({
  boxes: screen
    .queryAllByRole('checkbox', { checked: true })
    .map((box) => box.getAttribute('name')),
  survivor: screen
    .queryAllByRole('radio', { checked: true })
    .map((radio) => radio.getAttribute('value')),
});

describe('ChoiceForm', () => {
  it('[TAX-27] offers a box per type and the surviving type among the same types, each described', async () => {
    const { container } = renderForm(vi.fn<Action>());

    expect(screen.getByRole('group', { name: 'Types to merge' })).toHaveAccessibleDescription(
      'Choose two validated types or more. A type derived from the calendar takes part in no merge, so none is offered.',
    );
    expect(screen.getAllByRole('checkbox').map((box) => box.getAttribute('name'))).toStrictEqual(
      CANDIDATES.map((type) => `merge-type-${type.id}`),
    );
    expect(screen.getByRole('radiogroup', { name: 'Surviving type' })).toHaveAccessibleDescription(
      'Choose it among the types to merge: it keeps its identifier, and the others are merged into it.',
    );
    expect(screen.getAllByRole('radio').map((radio) => radio.getAttribute('value'))).toStrictEqual(
      CANDIDATES.map((type) => type.id),
    );
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TAX-27] labels each box and each choice by the name of its type, nothing ticked, and offers to send the choice', () => {
    renderForm(vi.fn<Action>());

    expect(
      NAMES.flatMap((name) => [
        screen.getByRole('checkbox', { name }),
        screen.getByRole('radio', { name }),
      ]),
    ).toHaveLength(CANDIDATES.length * 2);
    expect(ticked()).toStrictEqual({ boxes: [], survivor: [] });
    expect(screen.getByRole('button', { name: CHOOSE })).toBeEnabled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('[IHM-15] opens the definition of an event type from the label of the types to merge', () => {
    renderForm(vi.fn<Action>());

    expect(screen.getByRole('button', { name: 'Types to merge' })).toHaveTextContent(
      'Types to merge',
    );
    expect(screen.getAllByText(definition('eventType').text)).toHaveLength(1);
  });

  it('[TAX-27] sends the ticked types and the surviving type, each under its own name', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>().mockResolvedValue({ message: undefined });
    renderForm(action);

    await user.click(screen.getByRole('checkbox', { name: 'Public feud' }));
    await user.click(screen.getByRole('checkbox', { name: 'Contract standoff' }));
    await user.click(screen.getByRole('radio', { name: 'Contract standoff' }));
    await user.click(screen.getByRole('button', { name: CHOOSE }));

    await waitFor(() => {
      expect(sent(action)).toStrictEqual([
        [
          ['merge-type-public-feud', 'on'],
          ['merge-type-contract-standoff', 'on'],
          ['survivor', 'contract-standoff'],
        ],
      ]);
    });
  });

  it('[TAX-27] shows a refusal in its summary and keeps the boxes and the surviving type as the owner left them', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>().mockResolvedValue({ message: TOO_FEW });
    const { container } = renderForm(action);

    await user.click(screen.getByRole('checkbox', { name: 'Locker room rift' }));
    await user.click(screen.getByRole('radio', { name: 'Locker room rift' }));
    await user.click(screen.getByRole('button', { name: CHOOSE }));

    const summary = await screen.findByRole('alert', { name: SUMMARY_TITLE });
    expect(summary).toHaveTextContent(TOO_FEW);
    await waitFor(() => {
      expect(summary).toHaveFocus();
    });
    expect(ticked()).toStrictEqual({
      boxes: ['merge-type-locker-room-rift'],
      survivor: ['locker-room-rift'],
    });
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TAX-27] shows the reason of a choice that no longer holds, with what it still offers ticked', async () => {
    const { container } = renderForm(vi.fn<Action>(), {
      ticked: ['locker-room-rift', 'contract-standoff'],
      survivor: 'contract-standoff',
      message: TOO_FEW,
    });

    expect(screen.getByRole('alert', { name: SUMMARY_TITLE })).toHaveTextContent(TOO_FEW);
    expect(ticked()).toStrictEqual({
      boxes: ['merge-type-locker-room-rift', 'merge-type-contract-standoff'],
      survivor: ['contract-standoff'],
    });
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-58] [TAX-27] offline, says why the choice cannot be sent, and sends nothing', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>();
    renderForm(action);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => {
      globalThis.dispatchEvent(new Event('offline'));
    });

    await user.click(screen.getByRole('checkbox', { name: 'Public feud' }));
    await user.click(screen.getByRole('button', { name: CHOOSE }));

    expect(screen.getByRole('button', { name: CHOOSE })).toBeDisabled();
    expect(screen.getByRole('button', { name: CHOOSE })).toHaveAccessibleDescription(
      OFFLINE_REASON,
    );
    expect(action).not.toHaveBeenCalled();
  });
});
