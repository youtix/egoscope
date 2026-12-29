import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { CriterionForm } from './criterion-form';

import type { CriterionAction, CriterionFormProps, CriterionState } from './criterion-form';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const FIELD = 'switchedOffCriterion';
const CRITERION = 'Criterion switched off';
const SAVE = 'Save the criterion';
const CONFIRM = 'Save and recalculate';
const KEEP = 'Keep the current value';
const SAVED = 'Criterion saved.';
const IN_FORCE = 'This value is already in force, so nothing changed.';
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';

/** An action that answers each submit with the next of `answers`, and what it received. */
function actionOf(answers: readonly CriterionState[] = []) {
  const sent: { version: number; criterion: FormDataEntryValue | null }[] = [];
  const action = vi.fn<CriterionAction>(async (previous, formData) => {
    sent.push({ version: previous.version, criterion: formData.get(FIELD) });
    await Promise.resolve();
    return answers[sent.length - 1] ?? { version: previous.version };
  });
  return { action, sent };
}

/** The form of a type at version 1 with no criterion switched off, with `props`. */
function formOf(props: Partial<CriterionFormProps> = {}) {
  return (
    <CriterionForm
      action={actionOf().action}
      version={1}
      criterion={null}
      offersCoOccurring={false}
      {...props}
    />
  );
}

const list = () => screen.getByRole('combobox', { name: CRITERION });

const options = () =>
  within(list())
    .getAllByRole('option')
    .map((option) => option.textContent);

async function noViolations(): Promise<void> {
  await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
}

/** Saves the choice shown, through the confirmation. */
async function confirm(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByRole('button', { name: SAVE }));
  await user.click(await screen.findByRole('button', { name: CONFIRM }));
}

describe('CriterionForm', () => {
  it('[CL-TAX-17] shows its title, the value in force chosen among none and the criteria, without co-occurring cases', async () => {
    render(formOf({ criterion: 'injury_return' }));

    expect(
      screen.getByRole('region', { name: 'Switch off a doubtful-case criterion' }),
    ).toBeInTheDocument();
    expect(list()).toHaveValue('injury_return');
    expect(options()).toStrictEqual([
      'None',
      'Playing time too low',
      'Return from injury',
      'Unusual stakes',
      'Opponent strength',
    ]);
    expect(list()).toHaveAccessibleDescription(
      'A criterion switched off excludes no case of this type, whose profiles then carry a permanent warning.',
    );
    await noViolations();
  });

  it('[CL-TAX-17] offers co-occurring cases when the screen says so', () => {
    render(formOf({ offersCoOccurring: true }));

    expect(options()).toContain('Co-occurring');
    expect(list()).toHaveValue('');
  });

  it('[IHM-37] [CL-IHM-12] saves only once confirmed, the confirmation saying what is recalculated and what is lost', async () => {
    const user = userEvent.setup();
    const { action, sent } = actionOf();
    render(formOf({ action }));
    await user.selectOptions(list(), 'unusual_stakes');

    await user.click(screen.getByRole('button', { name: SAVE }));

    const dialog = await screen.findByRole('alertdialog', {
      name: 'Change the criterion switched off?',
    });
    expect(dialog).toHaveAccessibleDescription(
      'After this change, all profiles will be recalculated. What you typed in the sheet above and did not save will be lost.',
    );
    await noViolations();
    await user.click(within(dialog).getByRole('button', { name: KEEP }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(sent).toStrictEqual([]);

    await confirm(user);

    expect(sent).toStrictEqual([{ version: 1, criterion: 'unusual_stakes' }]);
  });

  it('[IHM-37] [IHM-58] offline, disables the button with its reason and sends nothing', async () => {
    const user = userEvent.setup();
    const { action, sent } = actionOf();
    render(formOf({ action }));
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => {
      globalThis.dispatchEvent(new Event('offline'));
    });

    const button = screen.getByRole('button', { name: SAVE });
    await user.click(button);

    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(OFFLINE_REASON);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(sent).toStrictEqual([]);
    await noViolations();
  });

  it.each([
    ['saved', SAVED],
    ['in_force', IN_FORCE],
  ] as const)('[CL-TAX-17] says that a save was %s', async (outcome, message) => {
    const user = userEvent.setup();
    render(formOf({ action: actionOf([{ version: 2, outcome }]).action }));

    expect(screen.queryByText(message)).not.toBeInTheDocument();
    await confirm(user);

    expect(await screen.findByText(message)).toBeVisible();
    await noViolations();
  });

  it('[CL-IHM-18] shows the type as it now stands, keeps the choice, and sends next the version shown', async () => {
    const user = userEvent.setup();
    const current = [[CRITERION, 'Opponent strength']] as const;
    const { action, sent } = actionOf([{ version: 4, current }]);
    render(formOf({ action }));
    await user.selectOptions(list(), 'unusual_stakes');

    await confirm(user);

    expect(await screen.findByRole('heading', { name: 'Changed elsewhere' })).toBeVisible();
    expect(screen.getByText('Opponent strength', { selector: 'dd' })).toBeVisible();
    expect(list()).toHaveValue('unusual_stakes');
    await noViolations();

    await confirm(user);

    expect(sent).toStrictEqual([
      { version: 1, criterion: 'unusual_stakes' },
      { version: 4, criterion: 'unusual_stakes' },
    ]);
  });

  it('[CL-IHM-18] sends the version that the screen read once it is newer than that of its last answer, keeping the choice', async () => {
    const user = userEvent.setup();
    const { action, sent } = actionOf([{ version: 2, outcome: 'saved' }]);
    const { rerender } = render(formOf({ action }));
    await confirm(user);
    await screen.findByText(SAVED);

    // A modification saved above renders the screen again with a newer version.
    rerender(formOf({ action, version: 5 }));
    await user.selectOptions(list(), 'unusual_stakes');
    rerender(formOf({ action, version: 6 }));
    await confirm(user);

    expect(sent.at(-1)).toStrictEqual({ version: 6, criterion: 'unusual_stakes' });
  });

  it('[CL-IHM-18] shows the criterion that the screen now reads in force, which its newer version would otherwise overwrite unseen', () => {
    const { rerender } = render(formOf());

    rerender(formOf({ version: 2, criterion: 'opponent_strength' }));

    expect(list()).toHaveValue('opponent_strength');
  });

  it('shows a refusal beside the field and in the summary', async () => {
    const user = userEvent.setup();
    const errors = { [FIELD]: 'Choose one of the values in the list.' };
    render(formOf({ action: actionOf([{ version: 1, errors }]).action }));

    await confirm(user);

    expect(await screen.findByRole('alert')).toHaveTextContent('The change was not saved');
    expect(screen.getByRole('alert')).toHaveTextContent('Choose one of the values in the list.');
    expect(list()).toHaveAccessibleDescription(/Choose one of the values in the list\./u);
    await noViolations();
  });
});
