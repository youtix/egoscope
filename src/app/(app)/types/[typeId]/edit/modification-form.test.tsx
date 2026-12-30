import { act, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { coverageThresholdBounds } from '@/lib/taxonomy';

import { ModificationForm } from './modification-form';

import type { EditAction } from './proposal-form';
import type { EditState } from './schema';
import type { AllAcceptanceAnswer } from './supplement-accept-all-actions';

const { acceptAll } = vi.hoisted(() => ({
  acceptAll: vi.fn<(typeId: unknown) => Promise<AllAcceptanceAnswer>>(),
}));
vi.mock(import('./supplement-accept-all-actions'), () => ({
  acceptAllProposedSupplements: acceptAll,
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const QUALIFY = 'Qualify the change';
const SAVE = 'Save the change';
const WIDER = 'A player leaves a practice, open to the press or not, before its end.';
const REASON = 'The walkouts of a practice open to the press count too.';
const SUBSTANTIVE_HINT =
  'Preset as substantive: the definition, a criterion, the dating rule or the coverage threshold changed.';

/** The answer of a save that broadened the type, with two supplements to create. */
const BROADENED: EditState = {
  version: 2,
  result: {
    kind: 'substantive_change',
    typeId: 'practice-walkout',
    versionNumber: 2,
    effects: {
      kind: 'research',
      broadening: {
        supplementsProposed: 2,
        lines: [
          {
            playerId: 'a',
            player: 'Abel Quinto',
            playerPage: '/players/a',
            offer: { action: 'create' },
            warning: 'incomplete_profile',
          },
          {
            playerId: 'b',
            player: 'Dario Penn',
            playerPage: '/players/b',
            offer: { action: 'create' },
            warning: null,
          },
        ],
      },
      narrowing: null,
    },
  },
};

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

/** The form of the validated sheet "Practice walkout", with `action`. */
function renderForm(action: EditAction) {
  return render(
    <ModificationForm
      action={action}
      version={1}
      defaults={{
        name: 'Practice walkout',
        definition: 'A player leaves a practice before its end.',
        datingRule: 'The day of the practice.',
      }}
      links={{
        typeSheet: '/types/practice-walkout',
        eventsToReview: '/types/practice-walkout/review-events',
      }}
      bounds={coverageThresholdBounds}
      showsKnownInAdvance
    />,
  );
}

async function noViolations(container: HTMLElement): Promise<void> {
  await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
}

/** Changes the definition and asks for the qualification. */
async function widenAndQualify(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  const field = screen.getByRole('textbox', { name: /^Definition/u });
  await user.clear(field);
  await user.type(field, WIDER);
  await user.click(screen.getByRole('button', { name: QUALIFY }));
}

describe('ModificationForm', () => {
  it('[TAX-21] [CL-TAX-17] shows the whole sheet without the criterion, and no qualification before the first step', () => {
    renderForm(vi.fn<EditAction>());

    expect(screen.getByRole('textbox', { name: /^Definition/u })).toHaveValue(
      'A player leaves a practice before its end.',
    );
    expect(screen.getByRole('textbox', { name: /^Definition/u })).toBeRequired();
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('combobox', { name: 'Criterion switched off' }),
    ).not.toBeInTheDocument();
  });

  it('[TAX-21] [TAX-22] asks for the qualification first, preset as the first step answered and said why, keeping the input', async () => {
    const user = userEvent.setup();
    const { action, sent } = actionOf([{ version: 1, preset: 'substantive' }]);
    const { container } = renderForm(action);

    await widenAndQualify(user);

    const kind = await screen.findByRole('radiogroup', { name: /^Kind of change/u });
    expect(kind).toHaveAccessibleDescription(SUBSTANTIVE_HINT);
    expect(
      screen.getAllByRole('radio', { checked: true }).map((radio) => radio.getAttribute('value')),
    ).toStrictEqual(['substantive']);
    expect(
      [/^Definition/u, /^Reason for the change/u].map(
        (name) => screen.getByRole<HTMLTextAreaElement>('textbox', { name }).value,
      ),
    ).toStrictEqual([WIDER, '']);
    expect(screen.getByRole('button', { name: SAVE })).toBeInTheDocument();
    expect(sent.map((fields) => [fields['definition'], 'qualification' in fields])).toStrictEqual([
      [WIDER, false],
    ]);
    await noViolations(container);
  });

  it('[TAX-22] [TAX-25] sends the qualification, the scope and the reason, then links a narrowing to the events to requalify', async () => {
    const user = userEvent.setup();
    const { action, sent } = actionOf([
      { version: 1, preset: 'formal' },
      {
        version: 2,
        result: {
          kind: 'substantive_change',
          typeId: 'practice-walkout',
          versionNumber: 2,
          effects: { kind: 'research', broadening: null, narrowing: { markedToRequalify: 1 } },
        },
      },
    ]);
    const { container } = renderForm(action);

    await widenAndQualify(user);
    await user.click(await screen.findByRole('radio', { name: 'Substantive change' }));
    await user.click(screen.getByRole('radio', { name: 'Narrows the type' }));
    await user.type(screen.getByRole('textbox', { name: /^Reason for the change/u }), REASON);
    await user.click(screen.getByRole('button', { name: SAVE }));

    expect(await screen.findByText('Substantive change saved as version 2.')).toBeVisible();
    expect(screen.getByText('1 event to requalify under the new version.')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Review the events to requalify' })).toHaveAttribute(
      'href',
      '/types/practice-walkout/review-events',
    );
    expect(sent[1]).toMatchObject({
      definition: WIDER,
      qualification: 'substantive',
      scope: 'narrows',
      reason: REASON,
    });
    expect(action.mock.calls[1]?.[0]).toStrictEqual({ version: 1, preset: 'formal' });
    await noViolations(container);
  });

  it('[TAX-24] [BKT-05] shows each acceptance, that of one supplement and that of all, in a form of its own, outside the form of the sheet', async () => {
    const user = userEvent.setup();
    const { action } = actionOf([{ version: 1, preset: 'substantive' }, BROADENED]);
    const { container } = renderForm(action);

    await widenAndQualify(user);
    await user.click(await screen.findByRole('button', { name: SAVE }));

    const [one, other] = await screen.findAllByRole<HTMLButtonElement>('button', {
      name: 'Accept the supplement',
    });
    const forAll = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Accept all the supplements',
    });
    const sheet = screen.getByRole<HTMLButtonElement>('button', { name: QUALIFY });
    const forms = [one, other, forAll, sheet].flatMap((button) => button?.form ?? []);
    expect(new Set(forms).size).toBe(4);
    expect(
      forms.filter((form) => forms.some((outer) => outer !== form && outer.contains(form))),
    ).toStrictEqual([]);
    await noViolations(container);
  });

  it('[TAX-24] [BKT-05] keeps the result of the save once all its supplements are accepted', async () => {
    const user = userEvent.setup();
    const { action } = actionOf([BROADENED]);
    acceptAll.mockResolvedValue({
      status: 'answered',
      served: ['a', 'b'].map((playerId) => ({
        playerId,
        action: 'created',
        request: { href: '/backtests/12', reference: 'REQ-2026-0012' },
      })),
      playersLeft: [],
    });
    const { container } = renderForm(action);
    await user.click(screen.getByRole('button', { name: QUALIFY }));

    await user.click(await screen.findByRole('button', { name: 'Accept all the supplements' }));

    expect(await screen.findAllByRole('link', { name: 'REQ-2026-0012' })).toHaveLength(2);
    expect(screen.getByText('Substantive change saved as version 2.')).toBeVisible();
    await noViolations(container);
  });

  it('[TAX-21] [TAX-22] shows the errors of the second step beside their fields, keeping the qualification step', async () => {
    const user = userEvent.setup();
    const error = 'Enter the reason for the change.';
    const { action } = actionOf([
      { version: 1, preset: 'substantive' },
      { version: 1, preset: 'substantive', errors: { reason: error } },
    ]);
    const { container } = renderForm(action);

    await widenAndQualify(user);
    await user.click(await screen.findByRole('button', { name: SAVE }));

    await waitFor(() => {
      expect(
        screen.getByRole('textbox', { name: /^Reason for the change/u }),
      ).toHaveAccessibleDescription(error);
    });
    expect(screen.getByRole('alert')).toHaveTextContent('The change was not saved');
    expect(screen.getByRole('button', { name: SAVE })).toBeInTheDocument();
    await noViolations(container);
  });

  it('[TAX-22] [CL-IHM-18] says that a preset no longer holds, choosing the new one and keeping the scope and the reason', async () => {
    const user = userEvent.setup();
    const message = 'The sheet changed since the kind of change was preset.';
    const { action } = actionOf([
      { version: 1, preset: 'formal' },
      { version: 1, preset: 'substantive', message },
    ]);
    const { container } = renderForm(action);

    await widenAndQualify(user);
    await user.click(await screen.findByRole('radio', { name: 'Narrows the type' }));
    await user.type(screen.getByRole('textbox', { name: /^Reason for the change/u }), REASON);
    await user.click(screen.getByRole('button', { name: SAVE }));

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(
      screen.getByRole('radiogroup', { name: /^Kind of change/u }),
    ).toHaveAccessibleDescription(SUBSTANTIVE_HINT);
    expect(
      screen.getAllByRole('radio', { checked: true }).map((radio) => radio.getAttribute('value')),
    ).toStrictEqual(['substantive', 'narrows']);
    expect(screen.getByRole('textbox', { name: /^Reason for the change/u })).toHaveValue(REASON);
    expect(screen.getByRole('textbox', { name: /^Definition/u })).toHaveValue(WIDER);
    await noViolations(container);
  });

  it('[CL-IHM-18] shows the sheet as it now stands beside the kept input', async () => {
    const user = userEvent.setup();
    const { action } = actionOf([
      { version: 1, preset: 'substantive' },
      { version: 2, preset: 'substantive', current: [['Name', 'Practice exit']] },
    ]);
    const { container } = renderForm(action);

    await widenAndQualify(user);
    await user.click(await screen.findByRole('button', { name: SAVE }));

    expect(await screen.findByRole('heading', { name: 'Changed elsewhere' })).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent(/Current version.*Practice exit/u);
    expect(screen.getByRole('textbox', { name: /^Definition/u })).toHaveValue(WIDER);
    await noViolations(container);
  });

  it('[IHM-58] keeps the submit from running offline, and says why', () => {
    renderForm(vi.fn<EditAction>());
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => {
      globalThis.dispatchEvent(new Event('offline'));
    });

    expect(screen.getByRole('button', { name: QUALIFY })).toBeDisabled();
    expect(screen.getByRole('button', { name: QUALIFY })).toHaveAccessibleDescription(
      'Unavailable offline: connect to the internet to do this.',
    );
  });
});
