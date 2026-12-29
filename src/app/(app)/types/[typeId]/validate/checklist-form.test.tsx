import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { ChecklistForm, SheetElements } from './checklist-form';

import type { ValidationState, ValidationTarget } from './schema';
import type { SheetContent, ValidationChecklist } from '@/lib/taxonomy';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const VALIDATE = 'Validate this type';
const NOT_VALIDATED = 'The type was not validated';
const POINTS: ValidationChecklist = [
  'public_fact',
  'yes_or_no_criteria',
  'single_type',
  'player_by_name',
  'independent_of_measured_game',
  'dating_press',
  'difficulty_given',
  'no_real_person',
];
const PUBLIC_FACT = 'The type is recognized by a public, observable fact.';
const NO_REAL_PERSON = 'The example names no real person.';
const SHEET: SheetContent = {
  name: 'Contract dispute',
  definition: 'A public dispute between a player and his club about his contract.',
  inclusionCriteria: 'The dispute is reported by at least two outlets.',
  exclusionCriteria: 'A routine negotiation that nobody reports.',
  datingRule: 'The day of the first report.',
  knownInAdvance: false,
  genericExample: 'A player refuses to report to camp.',
  documentationDifficulty: 'hard',
  cautionNotes: null,
  isIntimateSubject: false,
  coverageThresholdOutlets: null,
  coverageThresholdDays: null,
};

type Action = (
  target: ValidationTarget,
  previous: ValidationState,
  formData: FormData,
) => Promise<ValidationState>;

/** The form of the proposal `contract-dispute` as a page that read it at `version` shows it, over `action`. */
const formAt = (action: Action, version: number) => (
  <ChecklistForm action={action} typeId="contract-dispute" version={version} points={POINTS} />
);

/** The form of the proposal `contract-dispute` at version 3, over `action`. */
const renderForm = (action: Action) => render(formAt(action, 3));

/** The terms of `element` and their values, in order. */
function facts(element: HTMLElement): readonly (readonly [string | null, string | null])[] {
  return within(element)
    .getAllByRole('term')
    .map((term) => [term.textContent, term.nextElementSibling?.textContent ?? null]);
}

/** The browser going off or back on line, as the network does. */
function connection(isOnline: boolean): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(isOnline);
  act(() => {
    globalThis.dispatchEvent(new Event(isOnline ? 'online' : 'offline'));
  });
}

/** The boxes that the form sent checked, by name. */
const sent = (action: ReturnType<typeof vi.fn<Action>>) =>
  action.mock.calls.map(([target, , formData]) => [target, [...formData.keys()]]);

describe('ChecklistForm', () => {
  it('[CA-TAX-02] [TAX-12] presents the eight points to confirm one by one, then sends each confirmed box with the proposal and the version shown', async () => {
    const action = vi.fn<Action>().mockResolvedValue({ status: 'succeeded' });
    const { container } = renderForm(action);
    const user = userEvent.setup();

    const group = screen.getByRole('group', { name: 'Clean and datable checklist' });
    const boxes = within(group).getAllByRole('checkbox');
    expect(boxes.map((box) => box.getAttribute('name'))).toStrictEqual(
      POINTS.map((point) => `confirmed-${point}`),
    );
    expect(within(group).queryAllByRole('checkbox', { checked: true })).toStrictEqual([]);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    for (const box of boxes) {
      await user.click(box);
    }
    await user.click(screen.getByRole('button', { name: VALIDATE }));

    await waitFor(() => {
      expect(sent(action)).toStrictEqual([
        [
          { typeId: 'contract-dispute', expectedVersion: 3 },
          POINTS.map((point) => `confirmed-${point}`),
        ],
      ]);
    });
  });

  it('[CA-TAX-02] shows each point left unconfirmed beside its box and in the summary, and keeps the boxes the owner checked', async () => {
    const action = vi.fn<Action>().mockResolvedValue({
      status: 'failed',
      message: undefined,
      errors: {
        'confirmed-public_fact': `Confirm this point before you go on: ${PUBLIC_FACT}`,
        'confirmed-no_real_person': `Confirm this point before you go on: ${NO_REAL_PERSON}`,
      },
    });
    const { container } = renderForm(action);
    const user = userEvent.setup();
    await user.click(screen.getByRole('checkbox', { name: 'The fact targets a player by name.' }));

    await user.click(screen.getByRole('button', { name: VALIDATE }));

    const summary = await screen.findByRole('alert', { name: NOT_VALIDATED });
    expect(
      within(summary)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toStrictEqual([
      `Confirm this point before you go on: ${PUBLIC_FACT}`,
      `Confirm this point before you go on: ${NO_REAL_PERSON}`,
    ]);
    expect(screen.getByRole('checkbox', { name: PUBLIC_FACT })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(
      screen.getByRole('checkbox', { name: 'The fact targets a player by name.' }),
    ).toBeChecked();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TAX-12] [CL-IHM-19] shows a refusal of the whole form as its message', async () => {
    const message = 'This type no longer exists: open the types list to find those left.';
    renderForm(vi.fn<Action>().mockResolvedValue({ status: 'failed', message, errors: {} }));

    await userEvent.setup().click(screen.getByRole('button', { name: VALIDATE }));

    const summary = await screen.findByRole('alert', { name: NOT_VALIDATED });
    expect(within(summary).getByText(message)).toBeVisible();
  });

  it('[IHM-57] [IHM-58] makes "Validate this type" unavailable offline, and says why', () => {
    renderForm(vi.fn<Action>());
    connection(false);

    expect(screen.getByRole('button', { name: VALIDATE })).toBeDisabled();
    expect(screen.getByRole('button', { name: VALIDATE })).toHaveAccessibleDescription(
      'Unavailable offline: connect to the internet to do this.',
    );
    connection(true);
    expect(screen.getByRole('button', { name: VALIDATE })).toBeEnabled();
  });

  it('[CL-IHM-18] shows the proposal as it now stands after a change made elsewhere, and validates that version next, after a later refusal too', async () => {
    const action = vi
      .fn<Action>()
      .mockResolvedValueOnce({
        status: 'changed_elsewhere',
        current: { version: 5, sheet: { ...SHEET, datingRule: null } },
      })
      .mockResolvedValueOnce({ status: 'failed', message: 'Refused.', errors: {} })
      .mockResolvedValue({ status: 'succeeded' });
    const { container } = renderForm(action);
    const user = userEvent.setup();
    await user.click(screen.getByRole('checkbox', { name: PUBLIC_FACT }));

    await user.click(screen.getByRole('button', { name: VALIDATE }));

    const notice = await screen.findByRole('alert');
    expect(
      within(notice)
        .getAllByRole('heading')
        .map((heading) => heading.textContent),
    ).toStrictEqual(['Changed elsewhere', 'Current version']);
    expect([facts(notice)[4], within(notice).queryAllByRole('button')]).toStrictEqual([
      ['Dating rule', 'None'],
      [],
    ]);
    expect(screen.getByRole('checkbox', { name: PUBLIC_FACT })).toBeChecked();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    await user.click(screen.getByRole('button', { name: VALIDATE }));
    await screen.findByRole('alert', { name: NOT_VALIDATED });
    await user.click(screen.getByRole('button', { name: VALIDATE }));
    await waitFor(() => {
      expect(action.mock.calls.map(([target]) => target.expectedVersion)).toStrictEqual([3, 5, 5]);
    });
  });

  it('[CL-IHM-18] validates the version that the page read again shows, once it is newer than the one of the notice', async () => {
    const action = vi
      .fn<Action>()
      .mockResolvedValueOnce({
        status: 'changed_elsewhere',
        current: { version: 5, sheet: SHEET },
      })
      .mockResolvedValue({ status: 'succeeded' });
    const { rerender } = renderForm(action);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: VALIDATE }));
    await screen.findByRole('heading', { name: 'Changed elsewhere' });

    rerender(formAt(action, 6));
    await user.click(screen.getByRole('button', { name: VALIDATE }));

    await waitFor(() => {
      expect(action.mock.calls.map(([target]) => target.expectedVersion)).toStrictEqual([3, 6]);
    });
  });
});

describe('SheetElements', () => {
  it('[TAX-01] [IHM-15] lists the elements of TAX-01 in the order of the sheet, the dating rule opening its definition', async () => {
    const { container } = render(<SheetElements sheet={SHEET} />);

    expect(facts(container)).toStrictEqual([
      ['Name', 'Contract dispute'],
      ['Definition', SHEET.definition],
      ['Inclusion criteria', SHEET.inclusionCriteria],
      ['Exclusion criteria', SHEET.exclusionCriteria],
      [expect.stringContaining('Dating rule'), SHEET.datingRule],
      ['Example', SHEET.genericExample],
      ['Documentation difficulty', 'Hard'],
    ]);
    expect(screen.getByRole('button', { name: 'Dating rule' })).toBeVisible();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[CL-IHM-26] writes an element left empty as None, and the dating rule plain where it comes again', () => {
    const { container } = render(
      <SheetElements sheet={{ ...SHEET, datingRule: null, documentationDifficulty: null }} plain />,
    );

    expect(facts(container).slice(4)).toStrictEqual([
      ['Dating rule', 'None'],
      ['Example', SHEET.genericExample],
      ['Documentation difficulty', 'None'],
    ]);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
