import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { Form } from '@/lib/ui';

import { ValueField } from './parameter-fields';

import type { ValueFieldProps } from './parameter-fields';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const LIST_HINT = '; separate the items with commas or line breaks.';

/** The control of a parameter, inside the form that sends it; returns the page's root. */
function showField(props: ValueFieldProps): HTMLElement {
  const { container } = render(
    <Form action={vi.fn()} errorSummaryTitle="The value was not saved">
      <ValueField {...props} />
    </Form>,
  );
  return container;
}

/** Whether axe finds no violation of WCAG 2.2 AA in `container`. */
async function expectAccessible(container: HTMLElement): Promise<void> {
  await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
}

describe('ValueField', () => {
  it('[TRV-34] [CL-TRV-16] fills a whole number with the value in force, its allowed values under it, on the digits keypad', async () => {
    const container = showField({
      input: { kind: 'integer', min: 1, max: 100 },
      label: 'Maximum active players',
      allowed: '1 to 100',
      formValues: ['30'],
    });
    const field = screen.getByRole('textbox', { name: 'Maximum active players' });

    expect(field).toHaveValue('30');
    expect(field).toHaveAttribute('name', 'value');
    expect(field).toHaveAttribute('inputmode', 'numeric');
    expect(field).toHaveAccessibleDescription('1 to 100');
    await expectAccessible(container);
  });

  it('[TRV-34] gives a whole number that may be negative the full keyboard, which has the minus key', () => {
    showField({
      input: { kind: 'integer', min: -5, max: 5 },
      label: 'Offset',
      allowed: '-5 to 5',
      formValues: ['0'],
    });

    expect(screen.getByRole('textbox', { name: 'Offset' })).toHaveAttribute('inputmode', 'text');
  });

  it('[CL-TRV-12] leaves a quota limit not entered yet empty, on the digits keypad', () => {
    showField({
      input: { kind: 'quota_limit', min: 1, max: 1_000_000_000 },
      label: 'Stats source requests per day',
      allowed: 'A whole number from 1 to 1,000,000,000',
      formValues: [''],
    });
    const field = screen.getByRole('textbox', { name: 'Stats source requests per day' });

    expect(field).toHaveValue('');
    expect(field).toHaveAttribute('inputmode', 'numeric');
  });

  it('[TRV-34] gives a decimal the decimal keypad', () => {
    showField({
      input: { kind: 'decimal', min: 0.1, max: 10, step: 0.1 },
      label: 'Possible signal-to-noise',
      allowed: '0.1 to 10, in steps of 0.1',
      formValues: ['2'],
    });
    const field = screen.getByRole('textbox', { name: 'Possible signal-to-noise' });

    expect(field).toHaveValue('2');
    expect(field).toHaveAttribute('inputmode', 'decimal');
  });

  it('[TRV-34] shows a switch on or off as the value in force is', async () => {
    const container = showField({
      input: { kind: 'toggle' },
      label: 'Link check',
      allowed: 'On or off',
      formValues: ['on'],
    });

    expect(screen.getByRole('switch', { name: 'Link check' })).toBeChecked();
    expect(screen.getByRole('switch', { name: 'Link check' })).toHaveAttribute('name', 'value');
    await expectAccessible(container);
  });

  it('[TRV-34] shows a switch that is off unchecked', () => {
    showField({
      input: { kind: 'toggle' },
      label: 'Link check',
      allowed: 'On or off',
      formValues: [''],
    });

    expect(screen.getByRole('switch', { name: 'Link check' })).not.toBeChecked();
  });

  it('[TRV-34] lists the choices by their labels, the one in force chosen, each sent by its code', async () => {
    const container = showField({
      input: {
        kind: 'choice',
        options: [
          { code: 'regular_season', label: 'Regular season' },
          { code: 'postseason', label: 'Play-in and playoffs' },
        ],
      },
      label: 'Baseline for play-in and playoff games',
      allowed: 'Regular season, or play-in and playoffs',
      formValues: ['postseason'],
    });
    const field = screen.getByRole('combobox', { name: 'Baseline for play-in and playoff games' });

    expect(field).toHaveValue('postseason');
    expect(field).toHaveAttribute('name', 'value');
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toStrictEqual([
      'Regular season',
      'Play-in and playoffs',
    ]);
    await expectAccessible(container);
  });

  it.each([
    [{ kind: 'time_of_day' }, '15:00'],
    [{ kind: 'model_id', maxLength: 200 }, 'a-model'],
    [{ kind: 'time_zone' }, 'Europe/Paris'],
    [{ kind: 'optional_https_address', maxLength: 2000 }, 'https://example.org'],
  ] as const)('[TRV-34] writes a %o in one text field, on the full keyboard', (input, value) => {
    showField({ input, label: 'Setting', allowed: 'Allowed', formValues: [value] });
    const field = screen.getByRole('textbox', { name: 'Setting' });

    expect(field).toHaveValue(value);
    expect(field).toHaveAttribute('inputmode', 'text');
  });

  it.each([
    [{ kind: 'times_of_day', minCount: 1, maxCount: 6, gapMinutes: 60 }, '16:30, 23:00'],
    [{ kind: 'increasing_minutes', maxCount: 10, eachMax: 1440 }, '1, 5, 15'],
    [{ kind: 'domain_list', maxCount: 200 }, 'example.org, example.net'],
  ] as const)(
    '[TRV-34] writes a %o in one field, its items separated by commas',
    async (input, value) => {
      const container = showField({
        input,
        label: 'List',
        allowed: 'Up to 10 items',
        formValues: [value],
      });
      const field = screen.getByRole('textbox', { name: 'List' });

      expect(field).toHaveValue(value);
      expect(field).toHaveAttribute('name', 'value');
      expect(field).toHaveAccessibleDescription(`Up to 10 items${LIST_HINT}`);
      await expectAccessible(container);
    },
  );

  it('[TRV-34] writes a range of the day in two fields, its start then its end', async () => {
    const container = showField({
      input: { kind: 'time_range' },
      label: 'Quiet hours',
      allowed: 'Two times of day',
      formValues: ['23:00', '08:00'],
    });
    const start = screen.getByRole('textbox', { name: 'Start of Quiet hours' });
    const end = screen.getByRole('textbox', { name: 'End of Quiet hours' });

    expect([start, end].map((field) => field.getAttribute('name'))).toStrictEqual(['value', 'end']);
    expect(start).toHaveValue('23:00');
    expect(end).toHaveValue('08:00');
    expect(start).toHaveAccessibleDescription('Two times of day');
    await expectAccessible(container);
  });

  it('[TRV-34] starts empty when the screen gives no value', () => {
    showField({
      input: { kind: 'time_range' },
      label: 'Quiet hours',
      allowed: 'Two times',
      formValues: [],
    });

    expect(screen.getByRole('textbox', { name: 'Start of Quiet hours' })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: 'End of Quiet hours' })).toHaveValue('');
  });
});
