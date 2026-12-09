import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { DateInput } from './date-input';
import { Form } from './form';
import { FormField } from './form-field';

import type { ReactNode } from 'react';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

const PUBLIC_DATE_ERROR = 'Enter the public date in full, or leave it empty.';

function RefusedDate(): ReactNode {
  return (
    <Form
      action={() => undefined}
      errors={{ published: PUBLIC_DATE_ERROR }}
      errorSummaryTitle="The event was not saved"
    >
      <FormField name="published" label="Public date">
        <DateInput defaultValue="" />
      </FormField>
    </Form>
  );
}

describe('DateInput', () => {
  it('[IHM-62] is a date field named by its label and described by its hint', () => {
    render(
      <FormField name="published" label="Public date" hint="The day the press first wrote of it.">
        <DateInput defaultValue="2026-11-18" />
      </FormField>,
    );

    const field = screen.getByLabelText('Public date');
    expect(field).toHaveAttribute('type', 'date');
    expect(field).toHaveAttribute('name', 'published');
    expect(field).toHaveValue('2026-11-18');
    expect(field).toHaveAccessibleDescription('The day the press first wrote of it.');
    expect(field).not.toHaveAttribute('aria-invalid');
  });

  it('holds the date that the owner enters, written YYYY-MM-DD', async () => {
    const user = userEvent.setup();
    render(
      <FormField name="published" label="Public date">
        <DateInput />
      </FormField>,
    );

    await user.type(screen.getByLabelText('Public date'), '2026-11-18');

    expect(screen.getByLabelText('Public date')).toHaveValue('2026-11-18');
  });

  it('[IHM-61] [IHM-62] is invalid and described by its error inside a form that refused it', () => {
    render(<RefusedDate />);

    const field = screen.getByLabelText('Public date');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAccessibleDescription(PUBLIC_DATE_ERROR);
  });

  it('renders only inside a field, which labels it', () => {
    expect(() => render(<DateInput />)).toThrow(
      'DateInput renders only inside a FormField, which labels it.',
    );
  });

  it.each([
    ['empty', ''],
    ['filled', '2026-11-18'],
  ])('[IHM-61] passes the WCAG 2.2 AA rules %s', async (_state, value) => {
    const { container } = render(
      <FormField name="published" label="Public date">
        <DateInput defaultValue={value} />
      </FormField>,
    );

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules in error', async () => {
    const { container } = render(<RefusedDate />);

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
