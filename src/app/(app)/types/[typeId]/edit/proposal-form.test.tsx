import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { coverageThresholdBounds } from '@/lib/taxonomy';

import { ProposalForm } from './proposal-form';

import type { EditAction } from './proposal-form';
import type { EditState } from './schema';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const SAVE = 'Save the proposal';
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const DEFINITION = 'A player and his coach argue in front of the bench during a game.';

/** An action that answers each submit with the next of `answers`, and the fields it received. */
function actionOf(answers: readonly EditState[]) {
  const sent: Record<string, FormDataEntryValue>[] = [];
  const action = vi.fn<EditAction>(async (_previous, formData) => {
    sent.push(Object.fromEntries(formData));
    await Promise.resolve();
    return answers[sent.length - 1] ?? { version: 1 };
  });
  return { action, sent };
}

/** The form of the proposal "Bench dispute", with `action`. */
function renderForm(action: EditAction, isCoOccurringOffered = false) {
  return render(
    <ProposalForm
      action={action}
      version={1}
      defaults={{ name: 'Bench dispute', switchedOffCriterion: null }}
      links={{
        typeSheet: '/types/bench-dispute',
        eventsToReview: '/types/bench-dispute/review-events',
      }}
      bounds={coverageThresholdBounds}
      offersCoOccurring={isCoOccurringOffered}
      showsKnownInAdvance
    />,
  );
}

async function noViolations(container: HTMLElement): Promise<void> {
  await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
}

describe('ProposalForm', () => {
  it('[TAX-01] [TAX-20] sends every element of the sheet as typed, then says that the proposal was saved, without a version', async () => {
    const user = userEvent.setup();
    const { action, sent } = actionOf([
      { version: 2, result: { kind: 'proposal_saved', typeId: 'bench-dispute' } },
    ]);
    const { container } = renderForm(action);

    await user.type(screen.getByRole('textbox', { name: 'Definition' }), DEFINITION);
    await user.click(screen.getByRole('checkbox', { name: 'Known in advance' }));
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Criterion switched off' }),
      'Return from injury',
    );
    await user.click(screen.getByRole('button', { name: SAVE }));

    expect(await screen.findByText('Proposal saved. It still has no version.')).toBeVisible();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      name: 'Bench dispute',
      definition: DEFINITION,
      knownInAdvance: 'on',
      switchedOffCriterion: 'injury_return',
    });
    expect(screen.getByRole('link', { name: 'Open the type sheet' })).toHaveAttribute(
      'href',
      '/types/bench-dispute',
    );
    await noViolations(container);
  });

  it('[TAX-01] [CL-TAX-17] offers co-occurring cases only when the screen says so', () => {
    renderForm(vi.fn<EditAction>(), true);
    expect(
      within(screen.getByRole('combobox', { name: 'Criterion switched off' })).getByRole('option', {
        name: 'Co-occurring',
      }),
    ).toBeInTheDocument();
  });

  it('[TAX-01] [IHM-56] shows a refusal in the summary and beside its field, keeping what was typed', async () => {
    const user = userEvent.setup();
    const error = 'Enter a name for the type.';
    const { action } = actionOf([{ version: 1, errors: { name: error } }]);
    const { container } = renderForm(action);
    const name = screen.getByRole('textbox', { name: 'Name' });

    await user.clear(name);
    await user.type(name, ' '.repeat(3));
    await user.type(screen.getByRole('textbox', { name: 'Definition' }), DEFINITION);
    await user.click(screen.getByRole('button', { name: SAVE }));

    const summary = await screen.findByRole('alert');
    expect(summary).toHaveTextContent('The proposal was not saved');
    expect(summary).toHaveTextContent(error);
    expect(name).toHaveAccessibleDescription(error);
    expect(screen.getByRole('textbox', { name: 'Definition' })).toHaveValue(DEFINITION);
    await noViolations(container);
  });

  it('[CL-IHM-18] shows the sheet as it now stands beside the kept input, which a new save sends', async () => {
    const user = userEvent.setup();
    const changed: EditState = {
      version: 2,
      current: [
        ['Name', 'Bench quarrel'],
        ['Definition', 'None'],
      ],
    };
    const { action, sent } = actionOf([
      changed,
      { version: 3, result: { kind: 'proposal_saved', typeId: 'x' } },
    ]);
    const { container } = renderForm(action);

    await user.type(screen.getByRole('textbox', { name: 'Definition' }), DEFINITION);
    await user.click(screen.getByRole('button', { name: SAVE }));

    expect(await screen.findByRole('heading', { name: 'Changed elsewhere' })).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent(
      /compare it with the current version, then save again\..*Current version.*Bench quarrel/u,
    );
    expect(screen.getByRole('textbox', { name: 'Definition' })).toHaveValue(DEFINITION);
    await noViolations(container);

    await user.click(screen.getByRole('button', { name: SAVE }));
    await waitFor(() => {
      expect(action.mock.calls.map(([previous]) => previous)).toStrictEqual([
        { version: 1 },
        changed,
      ]);
    });
    expect(sent[1]).toMatchObject({ definition: DEFINITION });
  });

  it('[CL-IHM-19] shows a refusal that no field explains, keeping what was typed', async () => {
    const user = userEvent.setup();
    const message = 'This type no longer exists, so nothing was saved.';
    const { action } = actionOf([{ version: 1, message }]);
    renderForm(action);

    await user.type(screen.getByRole('textbox', { name: 'Definition' }), DEFINITION);
    await user.click(screen.getByRole('button', { name: SAVE }));

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('textbox', { name: 'Definition' })).toHaveValue(DEFINITION);
  });

  it('[IHM-58] keeps the save from running offline, and says why', () => {
    renderForm(vi.fn<EditAction>());
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => {
      globalThis.dispatchEvent(new Event('offline'));
    });

    expect(screen.getByRole('button', { name: SAVE })).toBeDisabled();
    expect(screen.getByRole('button', { name: SAVE })).toHaveAccessibleDescription(OFFLINE_REASON);
  });
});
