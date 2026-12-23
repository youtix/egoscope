import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { useActionState } from 'react';
import { describe, expect, it } from 'vitest';

import { Button, Form } from '@/lib/ui';

import { ChecklistFields } from './checklist-fields';
import { invalidSheetErrors, sheetRefusalErrors } from './sheet-errors';
import { parseConfirmedPoints, sheetPrefix } from './sheet-form-data';

import type { ChecklistFieldsProps } from './checklist-fields';
import type { CoverageThresholdBounds, ValidationChecklist } from '@/lib/taxonomy';
import type { FieldErrors } from '@/lib/ui';
import type { ReactNode } from 'react';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// The bounds of CL-TAX-14, which no checklist error writes.
const BOUNDS: CoverageThresholdBounds = { minOutlets: 2, maxOutlets: 10, minDays: 1, maxDays: 7 };
const VALIDATE = 'Validate the type';
const NOT_VALIDATED = 'The type was not validated';
const CHECKLIST = 'Clean and datable checklist';
const UNCONFIRMED = 'Confirm this point before you go on:';

// The points of a research type, as `checklistFor({ calendarDerivation: null })` gives them.
const RESEARCH_POINTS: ValidationChecklist = [
  'public_fact',
  'yes_or_no_criteria',
  'single_type',
  'player_by_name',
  'independent_of_measured_game',
  'dating_press',
  'difficulty_given',
  'no_real_person',
];
// The points of a calendar-derived type, as `checklistFor({ calendarDerivation: 'birthday' })`
// gives them: the schedule form of the dating point (CL-TAX-20).
const SCHEDULE_POINTS: ValidationChecklist = RESEARCH_POINTS.map((point) =>
  point === 'dating_press' ? 'dating_schedule' : point,
);
const RESEARCH_SENTENCES = [
  'The type is recognized by a public, observable fact.',
  'The criteria allow a yes-or-no decision.',
  'No fact belongs both to this type and to another validated type.',
  'The fact targets a player by name.',
  'No criterion depends on the measured game.',
  'The dating rule gives a single reference date, established by a dated press source.',
  'The documentation difficulty is given.',
  'The example names no real person.',
] as const;

type ChecklistFormProps = Readonly<{
  groups: readonly ChecklistFieldsProps[];
  /** What the action answers to the data it receives, as a Server Action would. */
  respond?: (formData: FormData) => FieldErrors;
}>;

const NO_ERRORS: FieldErrors = {};
const accept = (): FieldErrors => NO_ERRORS;

/** A screen's form around the checklists, wired as screens wire it, each one inside the sheet it belongs to. */
function ChecklistForm({ groups, respond = accept }: ChecklistFormProps): ReactNode {
  const [errors, dispatch] = useActionState(
    (_previous: FieldErrors, formData: FormData): FieldErrors => respond(formData),
    NO_ERRORS,
  );
  return (
    <Form action={dispatch} errors={errors} errorSummaryTitle={NOT_VALIDATED}>
      {groups.map((group, index) => (
        <fieldset key={group.prefix}>
          <legend>{`Sheet ${String(index + 1)}`}</legend>
          <ChecklistFields {...group} />
        </fieldset>
      ))}
      <Button type="submit" label={VALIDATE} />
    </Form>
  );
}

/** The labels of the boxes of `scope`, in the order of the page, and whether each is checked. */
function boxes(scope: HTMLElement): readonly (readonly [string, boolean])[] {
  return within(scope)
    .getAllByRole('checkbox')
    .map((box) => [box.closest('label')?.textContent ?? '', box.matches(':checked')] as const);
}

describe('ChecklistFields', () => {
  it('[TAX-12] [IHM-62] shows the eight points of a research type in order, under the legend of the checklist', async () => {
    const { container } = render(
      <ChecklistForm groups={[{ prefix: '', points: RESEARCH_POINTS }]} />,
    );

    const checklist = screen.getByRole('group', { name: CHECKLIST });
    expect(boxes(checklist)).toStrictEqual(RESEARCH_SENTENCES.map((text) => [text, false]));
    expect(
      within(checklist).getByRole('checkbox', { name: RESEARCH_SENTENCES[0] }),
    ).toHaveAttribute('name', 'confirmed-public_fact');
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TAX-12] [CL-TAX-20] gives a calendar-derived type the schedule form of the dating point, and checks the points given', async () => {
    const { container } = render(
      <ChecklistForm
        groups={[
          { prefix: '', points: SCHEDULE_POINTS, confirmed: ['single_type', 'dating_schedule'] },
        ]}
      />,
    );

    const checked = boxes(screen.getByRole('group', { name: CHECKLIST }));
    expect(checked.map(([text]) => text)).toContain(
      'The dating rule gives a single reference date, established by the schedule.',
    );
    expect(checked.filter(([, isChecked]) => isChecked).map(([text]) => text)).toStrictEqual([
      'No fact belongs both to this type and to another validated type.',
      'The dating rule gives a single reference date, established by the schedule.',
    ]);
    expect(checked).toHaveLength(8);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TAX-12] [IHM-62] sends the checked points to the parsing and asks to confirm each other one beside its box and in the summary', async () => {
    const user = userEvent.setup();
    const parsed: unknown[] = [];
    const respond = (formData: FormData): FieldErrors => {
      const confirmed = parseConfirmedPoints(formData, RESEARCH_POINTS, '');
      parsed.push(confirmed);
      return sheetRefusalErrors(
        {
          kind: 'unconfirmed_points',
          unconfirmed: RESEARCH_POINTS.filter((point) => !confirmed.includes(point)),
        },
        { prefix: '', bounds: BOUNDS },
      );
    };
    const { container } = render(
      <ChecklistForm groups={[{ prefix: '', points: RESEARCH_POINTS }]} respond={respond} />,
    );

    for (const sentence of RESEARCH_SENTENCES.slice(0, 6)) {
      await user.click(screen.getByRole('checkbox', { name: sentence }));
    }
    await user.click(screen.getByRole('button', { name: VALIDATE }));

    const summary = await screen.findByRole('alert', { name: NOT_VALIDATED });
    expect(parsed).toStrictEqual([RESEARCH_POINTS.slice(0, 6)]);
    expect(
      within(summary)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toStrictEqual([
      `${UNCONFIRMED} The documentation difficulty is given.`,
      `${UNCONFIRMED} The example names no real person.`,
    ]);
    expect(
      screen.getByRole('checkbox', { name: 'The example names no real person.' }),
    ).toHaveAccessibleDescription(`${UNCONFIRMED} The example names no real person.`);
    expect(screen.getByRole('checkbox', { name: RESEARCH_SENTENCES[0] })).toBeValid();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TAX-12] parses the checklists of two prefixed sheets of one form apart', async () => {
    const user = userEvent.setup();
    const parsed: unknown[] = [];
    const respond = (formData: FormData): FieldErrors => {
      parsed.push(
        parseConfirmedPoints(formData, RESEARCH_POINTS, sheetPrefix(0)),
        parseConfirmedPoints(formData, RESEARCH_POINTS, sheetPrefix(1)),
      );
      return invalidSheetErrors(
        { sheetIndex: 0, refusal: { kind: 'unconfirmed_points', unconfirmed: ['player_by_name'] } },
        BOUNDS,
      );
    };
    render(
      <ChecklistForm
        groups={[
          { prefix: sheetPrefix(0), points: RESEARCH_POINTS, confirmed: ['public_fact'] },
          { prefix: sheetPrefix(1), points: RESEARCH_POINTS },
        ]}
        respond={respond}
      />,
    );
    const first = screen.getByRole('group', { name: 'Sheet 1' });
    const second = screen.getByRole('group', { name: 'Sheet 2' });

    await user.click(within(second).getByRole('checkbox', { name: RESEARCH_SENTENCES[7] }));
    await user.click(within(second).getByRole('checkbox', { name: RESEARCH_SENTENCES[2] }));
    await user.click(screen.getByRole('button', { name: VALIDATE }));

    await screen.findByRole('alert', { name: NOT_VALIDATED });
    expect(parsed).toStrictEqual([['public_fact'], ['single_type', 'no_real_person']]);
    const unconfirmed = `${UNCONFIRMED} The fact targets a player by name.`;
    expect(
      within(first).getByRole('checkbox', { name: 'The fact targets a player by name.' }),
    ).toHaveAccessibleDescription(unconfirmed);
    expect(
      within(second).getByRole('checkbox', { name: 'The fact targets a player by name.' }),
    ).toBeValid();
  });
});
