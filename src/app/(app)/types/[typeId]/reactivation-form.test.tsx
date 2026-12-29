import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { ReactivateDecision } from './reactivation-form';

import type { DecisionState, DecisionTarget } from './decision-run';
import type { ValidationChecklist } from '@/lib/taxonomy';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const TYPE_ID = 'courtside-quarrel';
const VERSION = 3;
const NEWER_VERSION = 5;
// Three points of the eight are enough to tell the checked boxes from the other.
const POINTS: ValidationChecklist = ['public_fact', 'single_type', 'dating_press'];
const PUBLIC_FACT = 'The type is recognized by a public, observable fact.';
const SINGLE_TYPE = 'No fact belongs both to this type and to another validated type.';
const DATING =
  'The dating rule gives a single reference date, established by a dated press source.';
const REACTIVATE = 'Reactivate this type';
const REFUSED = 'The type was not reactivated';
const UNCONFIRMED = `Confirm this point before you go on: ${SINGLE_TYPE}`;
const CHANGED: DecisionState = {
  status: 'changed_elsewhere',
  message: 'This changed on another device or in a scheduled task.',
  current: {
    version: NEWER_VERSION,
    facts: [
      ['Status', 'Withdrawn'],
      ['Name', 'Courtside clash'],
    ],
  },
};
const REACTIVATED: DecisionState = { status: 'succeeded', message: 'Type reactivated' };

/** The form, answering each attempt with the next of `answers`, and what its action received. */
function reactivation(answers: readonly DecisionState[] = []) {
  const sent: { target: DecisionTarget; fields: unknown }[] = [];
  const action = async (target: DecisionTarget, data: FormData): Promise<DecisionState> => {
    sent.push({ target, fields: Object.fromEntries(data) });
    await Promise.resolve();
    return answers[sent.length - 1] ?? { status: 'idle' };
  };
  const { container } = render(
    <ReactivateDecision typeId={TYPE_ID} version={VERSION} action={action} points={POINTS} />,
  );
  return { container, sent, user: userEvent.setup() };
}

const box = (name: string) => screen.getByRole('checkbox', { name });
const checkedPoints = () => screen.getAllByRole('checkbox', { checked: true });
const submit = () => screen.getByRole('button', { name: REACTIVATE });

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

describe('ReactivateDecision', () => {
  it('[TAX-12] [TAX-32] asks for each point of the checklist, unchecked, and sends the confirmed ones with the version that the page showed', async () => {
    const { container, sent, user } = reactivation([REACTIVATED]);

    expect(
      within(screen.getByRole('group', { name: 'Clean and datable checklist' })).getAllByRole(
        'checkbox',
        { checked: false },
      ),
    ).toHaveLength(POINTS.length);
    await expect(violations(container)).resolves.toStrictEqual([]);

    for (const point of [PUBLIC_FACT, SINGLE_TYPE, DATING]) {
      await user.click(box(point));
    }
    await user.click(submit());

    expect(await screen.findByText('Type reactivated')).toBeVisible();
    expect(sent).toStrictEqual([
      {
        target: { typeId: TYPE_ID, expectedVersion: VERSION },
        fields: {
          'confirmed-public_fact': 'on',
          'confirmed-single_type': 'on',
          'confirmed-dating_press': 'on',
        },
      },
    ]);
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[TAX-32] shows the error of an unconfirmed point beside its box, and keeps the other boxes checked', async () => {
    const { container, user } = reactivation([
      {
        status: 'failed',
        message: UNCONFIRMED,
        fieldErrors: { 'confirmed-single_type': [UNCONFIRMED] },
      },
    ]);

    await user.click(box(PUBLIC_FACT));
    await user.click(box(DATING));
    await user.click(submit());

    const summary = await screen.findByRole('alert', { name: REFUSED });
    expect(within(summary).getByRole('link', { name: UNCONFIRMED })).toBeVisible();
    await waitFor(() => {
      expect(box(SINGLE_TYPE)).toHaveAccessibleDescription(UNCONFIRMED);
    });
    expect(checkedPoints()).toStrictEqual([box(PUBLIC_FACT), box(DATING)]);
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[TAX-32] [CL-IHM-19] says why the type was not reactivated', async () => {
    const message = 'This item no longer exists';
    const { container, user } = reactivation([{ status: 'failed', message, fieldErrors: {} }]);

    await user.click(submit());

    const summary = await screen.findByRole('alert', { name: REFUSED });
    expect(within(summary).getByText(message)).toBeVisible();
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[CL-IHM-18] shows a type that changed elsewhere as it now stands, keeps the checked boxes, and sends the version shown at the next attempt', async () => {
    const { container, sent, user } = reactivation([CHANGED, REACTIVATED]);

    await user.click(box(PUBLIC_FACT));
    await user.click(submit());

    expect(await screen.findByText('Changed elsewhere')).toBeVisible();
    expect(screen.getByText('Courtside clash')).toBeVisible();
    expect(checkedPoints()).toStrictEqual([box(PUBLIC_FACT)]);
    await expect(violations(container)).resolves.toStrictEqual([]);

    await user.click(submit());
    await screen.findByText('Type reactivated');

    expect(sent.map(({ target }) => target.expectedVersion)).toStrictEqual([
      VERSION,
      NEWER_VERSION,
    ]);
  });

  it('[IHM-58] offline, the reactivation is unavailable and says why', async () => {
    const { container } = reactivation();
    connection(false);

    expect(submit()).toBeDisabled();
    expect(submit()).toHaveAccessibleDescription(
      'Unavailable offline: connect to the internet to do this.',
    );
    await expect(violations(container)).resolves.toStrictEqual([]);

    connection(true);

    expect(submit()).toBeEnabled();
  });
});
