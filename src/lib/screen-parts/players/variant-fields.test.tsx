import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { useActionState, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { Button, Form } from '@/lib/ui';

import { VariantFields } from './variant-fields';
import { NEW_VARIANT, variantErrors } from './variant-form-data';

import type { VariantRow } from './variant-form-data';
import type { FieldErrors } from '@/lib/ui';
import type { ReactNode } from 'react';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const SAVE = 'Save the names';
const ADD = 'Add a name variant';
const REMOVE = 'Remove this name variant';
const REQUIRED = 'Enter this name variant, or remove it.';
const NEW_KEY = 90;

// Keys that are no position, so that a position given for a key removes nothing.
const ROWS: readonly VariantRow[] = [
  { key: 40, variant: { kind: 'nickname', text: 'The Anchor', isAmbiguous: true } },
  { key: 50, variant: { kind: 'spelling', text: 'Varga', isAmbiguous: false } },
  { key: 60, variant: { kind: 'nickname', text: 'Ansie', isAmbiguous: false } },
];

const NO_ERRORS: FieldErrors = {};
const accept = (): FieldErrors => NO_ERRORS;
const ignore = (): void => undefined;

type NamesFormProps = Readonly<{
  initialRows?: readonly VariantRow[];
  isTermShownAbove?: boolean;
  /** What the action answers to the data it receives, as a Server Action would. */
  respond?: (formData: FormData) => FieldErrors;
  /** Told of each callback of the part, beside the change that the form makes of it. */
  onAdd?: () => void;
  onRemove?: (key: number) => void;
}>;

/** A form around the part, which holds the rows in its own state as the player forms do. */
function NamesForm({
  initialRows = ROWS,
  isTermShownAbove = false,
  respond = accept,
  onAdd = ignore,
  onRemove = ignore,
}: NamesFormProps): ReactNode {
  const [rows, setRows] = useState(initialRows);
  const [errors, dispatch] = useActionState(
    (_previous: FieldErrors, formData: FormData): FieldErrors => respond(formData),
    NO_ERRORS,
  );
  return (
    <Form action={dispatch} errors={errors} errorSummaryTitle="The names were not saved">
      <VariantFields
        rows={rows}
        isTermShownAbove={isTermShownAbove}
        onAdd={() => {
          onAdd();
          setRows((current) => [...current, { key: NEW_KEY, variant: NEW_VARIANT }]);
        }}
        onRemove={(removed) => {
          onRemove(removed);
          setRows((current) => current.filter(({ key }) => key !== removed));
        }}
      />
      <Button type="submit" label={SAVE} />
    </Form>
  );
}

/** The queries of the row at `position`, counted from 1. */
const rowAt = (position: number) =>
  within(screen.getByRole('group', { name: `Name variant ${String(position)}` }));

/** The kind, text and ambiguous mark that each row shows, in order. */
const shownRows = () =>
  screen
    .queryAllByRole('group')
    .map((group) => [
      within(group).getByRole<HTMLSelectElement>('combobox', { name: 'Kind' }).value,
      within(group).getByRole<HTMLInputElement>('textbox', { name: 'Text' }).value,
      within(group).getByRole<HTMLInputElement>('checkbox', { name: 'Ambiguous' }).checked,
    ]);

describe('VariantFields', () => {
  it('[JOU-08] [JOU-09] shows the kind, the text and the mark of each row, and sends them under their positions', async () => {
    const user = userEvent.setup();
    const respond = vi.fn<(formData: FormData) => FieldErrors>(accept);
    const { container } = render(<NamesForm respond={respond} />);

    expect(shownRows()).toStrictEqual([
      ['nickname', 'The Anchor', true],
      ['spelling', 'Varga', false],
      ['nickname', 'Ansie', false],
    ]);
    expect(
      rowAt(1)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toStrictEqual(['Spelling variant', 'Nickname']);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);

    await user.click(screen.getByRole('button', { name: SAVE }));

    await waitFor(() => {
      expect(respond).toHaveBeenCalledOnce();
    });
    expect([...(respond.mock.calls[0]?.[0] ?? [])]).toStrictEqual([
      ['variant-0-kind', 'nickname'],
      ['variant-0-text', 'The Anchor'],
      ['variant-0-ambiguous', 'on'],
      ['variant-1-kind', 'spelling'],
      ['variant-1-text', 'Varga'],
      ['variant-2-kind', 'nickname'],
      ['variant-2-text', 'Ansie'],
    ]);
  });

  it('[JOU-09] asks once for a new row, which comes last and blank', async () => {
    const user = userEvent.setup();
    const onAdd = vi.fn<() => void>();
    render(<NamesForm onAdd={onAdd} />);

    await user.click(screen.getByRole('button', { name: ADD }));

    expect(onAdd).toHaveBeenCalledOnce();
    expect(shownRows()).toStrictEqual([
      ['nickname', 'The Anchor', true],
      ['spelling', 'Varga', false],
      ['nickname', 'Ansie', false],
      ['spelling', '', false],
    ]);
  });

  it('[JOU-09] asks once to remove a row by its key, and keeps what was typed in the others', async () => {
    const user = userEvent.setup();
    const onRemove = vi.fn<(key: number) => void>();
    render(<NamesForm onRemove={onRemove} />);
    await user.type(rowAt(1).getByRole('textbox', { name: 'Text' }), ' II');
    await user.type(rowAt(3).getByRole('textbox', { name: 'Text' }), ' V');
    await user.click(rowAt(3).getByRole('checkbox', { name: 'Ambiguous' }));

    await user.click(rowAt(2).getByRole('button', { name: REMOVE }));

    expect(onRemove.mock.calls).toStrictEqual([[50]]);
    expect(shownRows()).toStrictEqual([
      ['nickname', 'The Anchor II', true],
      ['nickname', 'Ansie V', true],
    ]);
  });

  it('[IHM-15] opens the definition of the term from the heading when nothing above does', async () => {
    const { container } = render(<NamesForm initialRows={[]} />);

    const heading = screen.getByRole('heading', { level: 2, name: 'Name variants' });
    const opened = screen.getByText(
      'The display name, spelling variants and nicknames under which the press names a followed player.',
      { exact: true },
    );
    expect(within(heading).getByRole('button')).toHaveAttribute('popovertarget', opened.id);
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-15] writes the plain label as the heading when the term already shows above', () => {
    render(<NamesForm isTermShownAbove />);

    const heading = screen.getByRole('heading', { level: 2, name: 'Name variants' });
    expect(within(heading).queryByRole('button')).not.toBeInTheDocument();
  });

  it('[JOU-09] shows the error of a refused text beside that text alone', async () => {
    const user = userEvent.setup();
    const { container } = render(
      <NamesForm respond={() => variantErrors([{ index: 1, problem: 'required' }])} />,
    );

    await user.click(screen.getByRole('button', { name: SAVE }));

    await waitFor(() => {
      expect(rowAt(2).getByRole('textbox', { name: 'Text' })).toBeInvalid();
    });
    expect(rowAt(2).getByRole('textbox', { name: 'Text' })).toHaveAccessibleDescription(REQUIRED);
    expect(rowAt(1).getByRole('textbox', { name: 'Text' })).toBeValid();
    expect(rowAt(3).getByRole('textbox', { name: 'Text' })).toBeValid();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
