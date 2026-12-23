import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { useActionState } from 'react';
import { describe, expect, it } from 'vitest';

import { Button, Form } from '@/lib/ui';

import { invalidSheetErrors, sheetRefusalErrors } from './sheet-errors';
import { SheetFields } from './sheet-fields';
import { parseProposalSheet, sheetPrefix } from './sheet-form-data';

import type { SheetRefusal } from './sheet-errors';
import type { SheetFieldsProps } from './sheet-fields';
import type { SheetDefaults } from './sheet-form-data';
import type { CoverageThresholdBounds } from '@/lib/taxonomy';
import type { FieldErrors } from '@/lib/ui';
import type { UserEvent } from '@testing-library/user-event';
import type { ReactNode } from 'react';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// The bounds of CL-TAX-14: 2 to 10 outlets within 1 to 7 days.
const BOUNDS: CoverageThresholdBounds = { minOutlets: 2, maxOutlets: 10, minDays: 1, maxDays: 7 };
const SAVE = 'Save the sheet';
const NOT_SAVED = 'The sheet was not saved';
const THRESHOLD_HINT =
  'Leave both empty for no threshold, or give 2 to 10 distinct outlets within 1 to 7 days.';
const CRITERION = 'Criterion switched off';

// A stored sheet, as the edit screen passes it with its criterion.
const STORED: SheetDefaults = {
  name: 'Trade request',
  definition: 'The player asks his team to trade him.',
  inclusionCriteria: 'A request reported by a dated press source.',
  exclusionCriteria: 'Rumors without a named source.',
  datingRule: 'The date of the first article.',
  knownInAdvance: true,
  genericExample: 'A guard asks to be traded before the deadline.',
  documentationDifficulty: 'hard',
  cautionNotes: null,
  isIntimateSubject: false,
  coverageThresholdOutlets: 3,
  coverageThresholdDays: 2,
  switchedOffCriterion: 'co_occurring',
};

type SheetFormProps = Readonly<{
  /** The groups of the form, each with its props but the bounds. */
  groups: readonly Omit<SheetFieldsProps, 'bounds'>[];
  /** What the action answers to the data it receives, as a Server Action would. */
  respond?: (formData: FormData) => FieldErrors;
}>;

const NO_ERRORS: FieldErrors = {};
const accept = (): FieldErrors => NO_ERRORS;

/** A screen's form around the groups, wired as screens wire it, each group named by its position. */
function SheetForm({ groups, respond = accept }: SheetFormProps): ReactNode {
  const [errors, dispatch] = useActionState(
    (_previous: FieldErrors, formData: FormData): FieldErrors => respond(formData),
    NO_ERRORS,
  );
  return (
    <Form action={dispatch} errors={errors} errorSummaryTitle={NOT_SAVED}>
      {groups.map((group, index) => (
        <fieldset key={group.prefix}>
          <legend>{`Sheet ${String(index + 1)}`}</legend>
          <SheetFields {...group} bounds={BOUNDS} />
        </fieldset>
      ))}
      <Button type="submit" label={SAVE} />
    </Form>
  );
}

/** The names of the controls of `container`, in the order of the page. */
function controlNames(container: HTMLElement): readonly string[] {
  return Array.from(container.querySelectorAll('input, textarea, select'), (control) =>
    control.getAttribute('name'),
  ).filter((name) => name !== null);
}

/** Fills the fields of the group in `scope` as the owner does, and picks its choices. */
async function fillSheet(user: UserEvent, scope: HTMLElement, name: string): Promise<void> {
  const group = within(scope);
  await user.type(group.getByRole('textbox', { name: 'Name' }), name);
  await user.type(group.getByRole('textbox', { name: 'Definition' }), 'A trade request.');
  await user.type(group.getByRole('textbox', { name: 'Dating rule' }), 'The first article.');
  await user.click(group.getByRole('checkbox', { name: 'Intimate subject' }));
  await user.selectOptions(
    group.getByRole('combobox', { name: 'Documentation difficulty' }),
    'Medium',
  );
  await user.type(group.getByRole('textbox', { name: 'Coverage threshold, outlets' }), '4');
  await user.type(group.getByRole('textbox', { name: 'Coverage threshold, days' }), '3.5');
  await user.selectOptions(group.getByRole('combobox', { name: CRITERION }), 'Unusual stakes');
}

// The control of each field of a sheet, by its role and its label, in the order of the sheet.
const LABELED_CONTROLS = [
  ['textbox', 'Name'],
  ['textbox', 'Definition'],
  ['textbox', 'Inclusion criteria'],
  ['textbox', 'Exclusion criteria'],
  ['textbox', 'Dating rule'],
  ['checkbox', 'Known in advance'],
  ['textbox', 'Example'],
  ['combobox', 'Documentation difficulty'],
  ['textbox', 'Caution notes'],
  ['checkbox', 'Intimate subject'],
  ['textbox', 'Coverage threshold, outlets'],
  ['textbox', 'Coverage threshold, days'],
  ['combobox', CRITERION],
] as const;

/** The value of each field that `scope` shows, found by its label as a person finds it: a box's is whether it is checked. */
function valuesByLabel(scope: HTMLElement): Readonly<Record<string, string | boolean>> {
  return Object.fromEntries(
    LABELED_CONTROLS.flatMap(([role, label]) => {
      const control = within(scope).queryByRole(role, { name: label });
      if (!(control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement)) {
        return control instanceof HTMLSelectElement ? [[label, control.value]] : [];
      }
      return [
        [
          label,
          control instanceof HTMLInputElement && control.type === 'checkbox'
            ? control.checked
            : control.value,
        ],
      ];
    }),
  );
}

// A refusal of the name and of the threshold, and the two sentences it gives.
const NAME_AND_THRESHOLD: SheetRefusal = {
  kind: 'invalid_fields',
  fields: { name: 'no_letters_or_digits', coverageThreshold: 'out_of_range' },
};
const NAME_ERROR =
  'Enter a name with at least one letter or digit, from which the type gets its identifier.';
const THRESHOLD_ERROR =
  'Give the coverage threshold in whole numbers, 2 to 10 outlets within 1 to 7 days, or leave both empty.';

/** Renders a form of one sheet whose action parses what it receives into `parsed` and refuses the name and the threshold, then fills and submits it. */
async function submitOneSheet(parsed: unknown[]): Promise<HTMLElement> {
  const user = userEvent.setup();
  const respond = (formData: FormData): FieldErrors => {
    parsed.push(parseProposalSheet(formData, ''));
    return sheetRefusalErrors(NAME_AND_THRESHOLD, { prefix: '', bounds: BOUNDS });
  };
  const { container } = render(
    <SheetForm
      groups={[{ prefix: '', isComplete: false, criterion: { offersCoOccurring: false } }]}
      respond={respond}
    />,
  );
  await fillSheet(user, container, '--');
  await user.click(screen.getByRole('button', { name: SAVE }));
  await screen.findByRole('alert', { name: NOT_SAVED });
  return container;
}

/** The words of the options of the criterion field, in their order. */
function offeredCriteria(): readonly (string | null)[] {
  return within(screen.getByRole('combobox', { name: CRITERION }))
    .getAllByRole('option')
    .map((option) => option.textContent);
}

describe('SheetFields', () => {
  it('[TAX-01] [CL-TAX-14] [CL-TAX-17] [IHM-62] shows the thirteen fields by their labels, empty, in the order of the sheet', async () => {
    const { container } = render(
      <SheetForm
        groups={[{ prefix: '', isComplete: false, criterion: { offersCoOccurring: true } }]}
      />,
    );

    expect(controlNames(container)).toStrictEqual([
      'name',
      'definition',
      'inclusionCriteria',
      'exclusionCriteria',
      'datingRule',
      'knownInAdvance',
      'genericExample',
      'documentationDifficulty',
      'cautionNotes',
      'isIntimateSubject',
      'coverageThresholdOutlets',
      'coverageThresholdDays',
      'switchedOffCriterion',
    ]);
    expect(valuesByLabel(container)).toStrictEqual({
      Name: '',
      Definition: '',
      'Inclusion criteria': '',
      'Exclusion criteria': '',
      'Dating rule': '',
      'Known in advance': false,
      Example: '',
      'Documentation difficulty': '',
      'Caution notes': '',
      'Intimate subject': false,
      'Coverage threshold, outlets': '',
      'Coverage threshold, days': '',
      [CRITERION]: '',
    });
    expect(
      screen.getByRole('textbox', { name: 'Coverage threshold, outlets' }),
    ).toHaveAccessibleDescription(THRESHOLD_HINT);
    expect(
      screen
        .getAllByRole('textbox', { name: /^Coverage threshold/u })
        .map((field) => field.getAttribute('inputmode')),
    ).toStrictEqual(['numeric', 'numeric']);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TAX-21] [CL-TAX-14] [CL-TAX-17] starts each field with the stored sheet, the threshold as its digits', async () => {
    const { container } = render(
      <SheetForm
        groups={[
          {
            prefix: '',
            defaults: STORED,
            isComplete: true,
            criterion: { offersCoOccurring: true },
          },
        ]}
      />,
    );

    expect(valuesByLabel(container)).toStrictEqual({
      Name: 'Trade request',
      Definition: 'The player asks his team to trade him.',
      'Inclusion criteria': 'A request reported by a dated press source.',
      'Exclusion criteria': 'Rumors without a named source.',
      'Dating rule': 'The date of the first article.',
      'Known in advance': true,
      Example: 'A guard asks to be traded before the deadline.',
      'Documentation difficulty': 'hard',
      'Caution notes': '',
      'Intimate subject': false,
      'Coverage threshold, outlets': '3',
      'Coverage threshold, days': '2',
      [CRITERION]: 'co_occurring',
    });
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[CL-TAX-17] leaves out the criterion where the operation does not take it', async () => {
    const { container } = render(
      <SheetForm groups={[{ prefix: '', defaults: STORED, isComplete: true }]} />,
    );

    expect(screen.queryByRole('combobox', { name: CRITERION })).not.toBeInTheDocument();
    expect(controlNames(container)).not.toContain('switchedOffCriterion');
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[CL-TAX-17] offers co-occurring cases only while they are offered', () => {
    const { rerender } = render(
      <SheetForm
        groups={[{ prefix: '', isComplete: false, criterion: { offersCoOccurring: false } }]}
      />,
    );

    expect(offeredCriteria()).toStrictEqual([
      'None',
      'Playing time too low',
      'Return from injury',
      'Unusual stakes',
      'Opponent strength',
    ]);

    rerender(
      <SheetForm
        groups={[{ prefix: '', isComplete: false, criterion: { offersCoOccurring: true } }]}
      />,
    );
    expect(offeredCriteria()).toContain('Co-occurring');
  });

  it('[CL-TAX-20] leaves out the known-in-advance mark of a calendar-derived type', () => {
    render(
      <SheetForm
        groups={[{ prefix: '', defaults: STORED, isComplete: true, showsKnownInAdvance: false }]}
      />,
    );

    expect(screen.queryByRole('checkbox', { name: 'Known in advance' })).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Intimate subject' })).toBeInTheDocument();
  });

  it('[TAX-01] [TAX-12] marks the name as required, and the six elements of TAX-01 only when the sheet must be complete', () => {
    const required = (): readonly (string | null)[] =>
      [...screen.getAllByRole('textbox'), ...screen.getAllByRole('combobox')]
        .filter((control) => control.getAttribute('aria-required') === 'true')
        .map((control) => control.getAttribute('name'));
    const { rerender } = render(
      <SheetForm
        groups={[{ prefix: '', isComplete: false, criterion: { offersCoOccurring: true } }]}
      />,
    );

    expect(required()).toStrictEqual(['name']);
    expect(screen.getAllByText('(required)')).toHaveLength(1);

    rerender(
      <SheetForm
        groups={[{ prefix: '', isComplete: true, criterion: { offersCoOccurring: true } }]}
      />,
    );
    expect(required()).toStrictEqual([
      'name',
      'definition',
      'inclusionCriteria',
      'exclusionCriteria',
      'datingRule',
      'genericExample',
      'documentationDifficulty',
    ]);
    expect(screen.getAllByText('(required)')).toHaveLength(7);
  });

  it('[TAX-01] [CL-TAX-14] [CL-TAX-17] sends the sheet as the owner typed it to the parsing', async () => {
    const parsed: unknown[] = [];
    await submitOneSheet(parsed);

    expect(parsed).toStrictEqual([
      {
        ok: true,
        value: {
          name: '--',
          definition: 'A trade request.',
          inclusionCriteria: '',
          exclusionCriteria: '',
          datingRule: 'The first article.',
          knownInAdvance: false,
          genericExample: '',
          documentationDifficulty: 'medium',
          cautionNotes: '',
          isIntimateSubject: true,
          coverageThreshold: { outlets: 4, days: NaN },
          switchedOffCriterion: 'unusual_stakes',
        },
      },
    ]);
  });

  it('[TAX-01] [CL-TAX-14] [IHM-62] shows each error of the refusal beside its field and in the summary', async () => {
    const container = await submitOneSheet([]);
    const summary = screen.getByRole('alert', { name: NOT_SAVED });

    expect(
      within(summary)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toStrictEqual([NAME_ERROR, THRESHOLD_ERROR]);
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveAccessibleDescription(NAME_ERROR);
    expect(
      screen.getByRole('textbox', { name: 'Coverage threshold, outlets' }),
    ).toHaveAccessibleDescription(`${THRESHOLD_HINT} ${THRESHOLD_ERROR}`);
    expect(screen.getByRole('textbox', { name: 'Coverage threshold, days' })).toBeValid();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TAX-01] [TAX-12] parses two prefixed sheets of one form apart and shows the errors of a split sheet on its own fields', async () => {
    const user = userEvent.setup();
    const parsed: unknown[] = [];
    const respond = (formData: FormData): FieldErrors => {
      parsed.push(
        parseProposalSheet(formData, sheetPrefix(0)),
        parseProposalSheet(formData, sheetPrefix(1)),
      );
      return invalidSheetErrors(
        { sheetIndex: 1, refusal: { kind: 'incomplete_sheet', missing: ['exclusionCriteria'] } },
        BOUNDS,
      );
    };
    const both = { isComplete: true, criterion: { offersCoOccurring: true } };
    render(
      <SheetForm
        groups={[
          { prefix: sheetPrefix(0), ...both },
          { prefix: sheetPrefix(1), ...both },
        ]}
        respond={respond}
      />,
    );
    const first = screen.getByRole('group', { name: 'Sheet 1' });
    const second = screen.getByRole('group', { name: 'Sheet 2' });

    await fillSheet(user, first, 'Trade request, public');
    await user.type(
      within(second).getByRole('textbox', { name: 'Name' }),
      'Trade request, reported',
    );
    await user.click(within(second).getByRole('checkbox', { name: 'Known in advance' }));
    await user.click(screen.getByRole('button', { name: SAVE }));

    const summary = await screen.findByRole('alert', { name: NOT_SAVED });
    const sentTexts = {
      definition: '',
      inclusionCriteria: '',
      exclusionCriteria: '',
      datingRule: '',
      genericExample: '',
      cautionNotes: '',
    };
    expect(parsed).toStrictEqual([
      {
        ok: true,
        value: {
          ...sentTexts,
          name: 'Trade request, public',
          definition: 'A trade request.',
          datingRule: 'The first article.',
          knownInAdvance: false,
          documentationDifficulty: 'medium',
          isIntimateSubject: true,
          coverageThreshold: { outlets: 4, days: NaN },
          switchedOffCriterion: 'unusual_stakes',
        },
      },
      {
        ok: true,
        value: {
          ...sentTexts,
          name: 'Trade request, reported',
          knownInAdvance: true,
          isIntimateSubject: false,
        },
      },
    ]);
    const missing = 'Exclusion criteria is needed for a validated type: fill it in.';
    expect(within(summary).getByRole('link', { name: missing })).toBeInTheDocument();
    expect(
      within(second).getByRole('textbox', { name: 'Exclusion criteria' }),
    ).toHaveAccessibleDescription(missing);
    expect(within(first).getByRole('textbox', { name: 'Exclusion criteria' })).toBeValid();
  });
});
