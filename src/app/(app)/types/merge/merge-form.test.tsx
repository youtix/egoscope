import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { assertNoBettingWords, definition } from '@/lib/wording';

import { MergeForm } from './merge-form';

import type { SaveState, TypesToMerge } from './schema';
import type { SheetContent } from '@/lib/taxonomy';
import type { Mock } from 'vitest';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

const TYPES: TypesToMerge = {
  survivor: { typeId: 'locker-room-rift', name: 'Locker room rift', expectedVersion: 3 },
  absorbed: [{ typeId: 'public-feud', name: 'Public feud', expectedVersion: 5 }],
};
const SHEET: SheetContent = {
  name: 'Locker room rift',
  definition: 'A quarrel of the player with his team.',
  inclusionCriteria: 'Two outlets report it.',
  exclusionCriteria: 'A joke.',
  datingRule: 'The day of the first article.',
  knownInAdvance: false,
  genericExample: 'A player answers his coach in the press.',
  documentationDifficulty: 'medium',
  cautionNotes: null,
  isIntimateSubject: true,
  coverageThresholdOutlets: 3,
  coverageThresholdDays: 2,
};
const POINTS = [
  'public_fact',
  'yes_or_no_criteria',
  'single_type',
  'player_by_name',
  'independent_of_measured_game',
  'dating_press',
  'difficulty_given',
  'no_real_person',
] as const;
const UNION =
  'Does the merged sheet cover at least everything that the sheets of the chosen types cover?';
const MORE = 'Does the merged sheet also cover facts that none of these sheets covers?';
const MERGE = 'Merge these types';
const SUMMARY = 'These types were not merged';
const UNAVAILABLE = 'The app cannot merge these types right now: try again in a few minutes.';

type Action = (previous: SaveState, formData: FormData) => Promise<SaveState>;

/** An action that gives `answers` in turn. */
function answering(...answers: readonly SaveState[]): Mock<Action> {
  const action = vi.fn<Action>();
  for (const answer of answers) {
    action.mockResolvedValueOnce(answer);
  }
  return action;
}

function renderForm(action: Action) {
  return render(
    <MergeForm
      action={action}
      types={TYPES}
      sheet={SHEET}
      bounds={{ minOutlets: 2, maxOutlets: 10, minDays: 1, maxDays: 7 }}
      points={POINTS}
      typeSheetPath="/types/locker-room-rift"
      eventsToReviewPath="/types/locker-room-rift/review-events"
    />,
  );
}

/** Checks what the screen shows now: its accessibility and its vocabulary. */
async function checkState(container: HTMLElement): Promise<void> {
  await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  assertNoBettingWords(container.textContent);
}

const definitionField = () => screen.getByRole('textbox', { name: /^Definition/u });

/** The fields that the form would send with a value, in its order. */
function filledFields(): [string, FormDataEntryValue][] {
  const button = screen.getByRole('button', { name: MERGE });
  if (!(button instanceof HTMLButtonElement) || button.form === null) {
    throw new TypeError('The button submits a form.');
  }
  return [...new FormData(button.form)].filter(([, value]) => value !== '');
}

// The absorbed type, renamed on another device since the screen was read.
const CHANGED = {
  types: {
    ...TYPES,
    absorbed: [{ typeId: 'public-feud', name: 'Open feud', expectedVersion: 6 }],
  },
  status: 'changed_elsewhere',
  current: { ...SHEET, name: 'Open feud', definition: 'A quarrel in public.' },
} as const satisfies SaveState;

/** Each field that `notice` shows, with its value. */
function fieldsOf(notice: HTMLElement): readonly (readonly (string | null | undefined)[])[] {
  const values = within(notice).getAllByRole('definition');
  return within(notice)
    .getAllByRole('term')
    .map((term, index) => [term.textContent, values[index]?.textContent]);
}

describe('MergeForm', () => {
  it('[TAX-27] [TAX-12] [CL-TAX-14] starts from the sheet of the surviving type as stored, with the eight points to confirm and nothing answered', async () => {
    const { container } = renderForm(vi.fn<Action>());

    expect(filledFields()).toStrictEqual([
      ['name', 'Locker room rift'],
      ['definition', 'A quarrel of the player with his team.'],
      ['inclusionCriteria', 'Two outlets report it.'],
      ['exclusionCriteria', 'A joke.'],
      ['datingRule', 'The day of the first article.'],
      ['genericExample', 'A player answers his coach in the press.'],
      ['documentationDifficulty', 'medium'],
      ['isIntimateSubject', 'on'],
      ['coverageThresholdOutlets', '3'],
      ['coverageThresholdDays', '2'],
    ]);
    const checklist = screen.getByRole('group', { name: 'Clean and datable checklist' });
    expect(
      within(checklist)
        .getAllByRole('checkbox')
        .map((box) => box.getAttribute('name')),
    ).toStrictEqual(POINTS.map((point) => `confirmed-${point}`));
    expect(screen.queryByRole('combobox', { name: /Criterion/u })).not.toBeInTheDocument();
    await checkState(container);
  });

  it('[CL-TAX-08] asks both questions, each required, with yes and no and no answer at first', () => {
    renderForm(vi.fn<Action>());

    for (const question of [UNION, MORE]) {
      const group = screen.getByRole('radiogroup', { name: question });
      expect(group).toBeRequired();
      expect(group).toHaveTextContent(/YesNo$/u);
      expect(
        within(group)
          .getAllByRole('radio', { checked: false })
          .map((radio) => radio.getAttribute('value')),
      ).toStrictEqual(['yes', 'no']);
    }
  });

  it('[IHM-15] opens the definitions of a type sheet and of a dating rule above the fields', () => {
    renderForm(vi.fn<Action>());

    for (const term of ['typeSheet', 'datingRule'] as const) {
      const { label, text } = definition(term);
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
      expect(screen.getByText(text)).toBeInTheDocument();
    }
  });

  it('[TAX-27] [CL-IHM-18] sends the input with the types at the versions shown', async () => {
    const user = userEvent.setup();
    const action = answering({
      types: TYPES,
      status: 'refused',
      message: UNAVAILABLE,
      errors: {},
    });
    const { container } = renderForm(action);

    await user.clear(definitionField());
    await user.type(definitionField(), 'Any quarrel.');
    await user.click(
      within(screen.getByRole('radiogroup', { name: UNION })).getByRole('radio', { name: 'No' }),
    );
    await user.click(
      within(screen.getByRole('radiogroup', { name: MORE })).getByRole('radio', { name: 'Yes' }),
    );
    await user.click(screen.getByRole('button', { name: MERGE }));

    const summary = await screen.findByRole('alert', { name: SUMMARY });
    expect(summary).toHaveTextContent(UNAVAILABLE);
    await waitFor(() => {
      expect(summary).toHaveFocus();
    });
    const [previous, sent] = action.mock.calls[0] ?? [];
    expect(previous).toStrictEqual({ types: TYPES, status: 'idle' });
    expect(
      ['definition', 'covers-union', 'covers-more'].map((name) => sent?.get(name)),
    ).toStrictEqual(['Any quarrel.', 'no', 'yes']);
    expect(definitionField()).toHaveValue('Any quarrel.');
    await checkState(container);
  });

  it('[TAX-12] [CL-TAX-08] shows each refusal of a field, a question and a point beside it and in the summary', async () => {
    const user = userEvent.setup();
    const errors = {
      datingRule: 'Dating rule is needed for a validated type: fill it in.',
      'covers-union': `Answer yes or no: ${UNION}`,
      'confirmed-single_type': 'Confirm this point before you go on.',
    };
    const { container } = renderForm(
      answering({ types: TYPES, status: 'refused', message: undefined, errors }),
    );

    await user.click(screen.getByRole('button', { name: MERGE }));

    const summary = await screen.findByRole('alert', { name: SUMMARY });
    expect(
      within(summary)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toStrictEqual(Object.values(errors));
    expect(screen.getByRole('textbox', { name: /^Dating rule/u })).toHaveAccessibleDescription(
      errors.datingRule,
    );
    expect(screen.getByRole('radiogroup', { name: UNION })).toHaveAccessibleDescription(
      errors['covers-union'],
    );
    expect(screen.getByRole('checkbox', { name: /No fact belongs both/u })).toBeInvalid();
    await checkState(container);
  });

  it('[CL-IHM-18] shows every field of the type that changed elsewhere as it now stands, in place of a refusal', async () => {
    const user = userEvent.setup();
    const { container } = renderForm(answering(CHANGED));

    await user.click(screen.getByRole('button', { name: MERGE }));

    const notice = await screen.findByRole('alert');
    expect(
      within(notice)
        .getAllByRole('heading')
        .map((heading) => heading.textContent),
    ).toStrictEqual(['Changed elsewhere', 'Current version']);
    expect(notice).toHaveTextContent(
      'This changed on another device or in a scheduled task. Your input is kept below: compare it with the current version, then save again.',
    );
    expect(fieldsOf(notice)).toStrictEqual([
      ['Name', 'Open feud'],
      ['Definition', 'A quarrel in public.'],
      ['Inclusion criteria', 'Two outlets report it.'],
      ['Exclusion criteria', 'A joke.'],
      ['Dating rule', 'The day of the first article.'],
      ['Known in advance', 'No'],
      ['Example', 'A player answers his coach in the press.'],
      ['Documentation difficulty', 'Medium'],
      ['Caution notes', 'None'],
      ['Intimate subject', 'Yes'],
      ['Coverage threshold, outlets', '3'],
      ['Coverage threshold, days', '2'],
    ]);
    expect(screen.queryByRole('alert', { name: SUMMARY })).not.toBeInTheDocument();
    await checkState(container);
  });

  it('[CL-IHM-18] keeps the input after a type changed elsewhere, and sends the versions of that answer next', async () => {
    const user = userEvent.setup();
    const action = answering(CHANGED, CHANGED);
    renderForm(action);
    await user.clear(definitionField());
    await user.type(definitionField(), 'Any quarrel.');

    await user.click(screen.getByRole('button', { name: MERGE }));
    await screen.findByRole('alert');
    expect(definitionField()).toHaveValue('Any quarrel.');
    await user.click(screen.getByRole('button', { name: MERGE }));

    await waitFor(() => {
      expect(action).toHaveBeenCalledTimes(2);
    });
    expect(action.mock.calls[1]?.[0]).toStrictEqual(CHANGED);
    expect(action.mock.calls[1]?.[1].get('definition')).toBe('Any quarrel.');
  });

  it('[TAX-27] writes a difficulty that the changed type does not give as none', async () => {
    const user = userEvent.setup();
    renderForm(answering({ ...CHANGED, current: { ...SHEET, documentationDifficulty: null } }));

    await user.click(screen.getByRole('button', { name: MERGE }));

    expect(fieldsOf(await screen.findByRole('alert'))).toContainEqual([
      'Documentation difficulty',
      'None',
    ]);
  });

  it('[TAX-27] [TAX-25] gives way to the result once the merge is saved', async () => {
    const user = userEvent.setup();
    const { container } = renderForm(
      answering({
        types: TYPES,
        status: 'saved',
        survivorName: 'Public rift',
        versionNumber: 4,
        eventsToReview: 3,
      }),
    );

    await user.click(screen.getByRole('button', { name: MERGE }));

    expect(await screen.findByText('Public feud is merged into Public rift.')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('The types are merged.');
    expect(
      screen.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')]),
    ).toStrictEqual([
      ['Type sheet', '/types/locker-room-rift'],
      ['Events to review', '/types/locker-room-rift/review-events'],
    ]);
    expect(screen.queryByRole('button', { name: MERGE })).not.toBeInTheDocument();
    await checkState(container);
  });

  it('[IHM-58] [TAX-27] offline, says why the merge cannot be saved, and sends nothing', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>();
    renderForm(action);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    act(() => {
      globalThis.dispatchEvent(new Event('offline'));
    });

    const button = screen.getByRole('button', { name: MERGE });
    expect(button).toHaveAccessibleDescription(
      'Unavailable offline: connect to the internet to do this.',
    );
    await user.click(button);
    expect(action).toHaveBeenCalledTimes(0);
  });
});
