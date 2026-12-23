import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, onTestFinished } from 'vitest';

import { Form } from './form';
import { FormField } from './form-field';
import { Select } from './select';
import { TextInput } from './text-input';

import type { FormFieldProps } from './form-field';
import type { ReactNode } from 'react';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

const RESEARCH_CONFIDENCE_DEFINITION =
  "The level, high, medium or low, that the research AI gives each historical event under the prompt's rule.";
const EVENT_TYPE_DEFINITION = 'A category of events, defined by a type sheet you validated.';

const HINT = "The research AI's own level.";
const LEVELS = [
  { value: 'high', label: 'High' },
  { value: 'low', label: 'Low' },
];

/**
 * Shows the definitions, as a browser shows one that is open. jsdom has no popover API, so
 * a definition is never open here: its own style sheet gives an unopened one `display:
 * none`, and this rule shows it, to see what names and describes a control while it shows.
 * A real browser opens and closes it in e2e/ui-gallery-terms.spec.ts.
 */
function showDefinitions(): void {
  const rule = document.createElement('style');
  rule.textContent = '[popover] { display: block !important; }';
  document.head.append(rule);
  onTestFinished(() => {
    rule.remove();
  });
}

/** A field of the research confidence, a list, with `term` when the test gives one. */
function ConfidenceField(props: Readonly<Partial<Omit<FormFieldProps, 'children'>>>): ReactNode {
  return (
    <FormField name="confidence" label="Research confidence" hint={HINT} {...props}>
      <Select options={LEVELS} />
    </FormField>
  );
}

/** The `<label>` whose words are `words`. */
function labelOf(words: string): HTMLLabelElement {
  const label = screen.getByText(words, { selector: 'label' });
  if (!(label instanceof HTMLLabelElement)) {
    throw new TypeError('A label is expected.');
  }
  return label;
}

describe('FormField with a glossary term', () => {
  it('[IHM-15] [CL-IHM-26] has a button named by the label beside it, outside it, which opens the definition of the term', () => {
    render(<ConfidenceField term="researchConfidence" />);

    const button = screen.getByRole('button', { name: 'Research confidence' });
    const definition = screen.getByText(RESEARCH_CONFIDENCE_DEFINITION, { exact: true });
    const label = labelOf('Research confidence');

    expect(button).toHaveAttribute('type', 'button');
    expect(button).toHaveAttribute('popovertarget', definition.id);
    expect(definition).toHaveAttribute('popover', 'auto');
    expect(label).not.toContainElement(button);
    expect(label).not.toContainElement(definition);
  });

  it('[IHM-62] keeps the label tied to its control', () => {
    render(<ConfidenceField term="researchConfidence" />);

    expect(labelOf('Research confidence')).toHaveAttribute('for', screen.getByRole('combobox').id);
  });

  it('[IHM-61] gives the button a target of at least a thumb, and keeps the label words beside it', () => {
    render(<ConfidenceField term="researchConfidence" />);

    expect(screen.getByRole('button', { name: 'Research confidence' })).toHaveClass(
      'min-h-touch',
      'min-w-touch',
      'shrink-0',
    );
    expect(labelOf('Research confidence')).toHaveClass('max-w-[calc(100%-3rem)]');
  });

  it("[IHM-62] keeps the control's name the label alone, and its description the hint, while the definition shows", () => {
    showDefinitions();
    render(<ConfidenceField term="researchConfidence" />);

    expect(screen.getByText(RESEARCH_CONFIDENCE_DEFINITION)).toBeVisible();
    const list = screen.getByRole('combobox');
    expect(list).toHaveAccessibleName('Research confidence');
    expect(list).toHaveAccessibleDescription(HINT);
  });

  it('[IHM-62] finds the control alone by its label, the button being named by a hidden copy of the words', () => {
    render(<ConfidenceField term="researchConfidence" />);

    const button = screen.getByRole('button', { name: 'Research confidence' });
    expect(screen.getByLabelText('Research confidence')).toBe(screen.getByRole('combobox'));
    expect(button).not.toHaveAttribute('aria-labelledby');
    expect(button).not.toHaveAttribute('aria-label');
  });

  it('[IHM-62] focuses the control from the label words, and leaves it alone from the button', async () => {
    const user = userEvent.setup();
    render(<ConfidenceField term="researchConfidence" />);
    const list = screen.getByRole('combobox');
    const button = screen.getByRole('button', { name: 'Research confidence' });

    await user.click(button);

    expect(button).toHaveFocus();
    expect(list).not.toHaveFocus();

    await user.click(labelOf('Research confidence'));

    expect(list).toHaveFocus();
  });

  it("[IHM-15] [CL-IHM-26] names the button by the screen's words without the required mark, and keeps the term's definition", () => {
    render(<ConfidenceField label="Types" term="eventType" requiredMark="(required)" />);

    const button = screen.getByRole('button', { name: 'Types' });
    expect(button).toHaveAttribute(
      'popovertarget',
      screen.getByText(EVENT_TYPE_DEFINITION, { exact: true }).id,
    );
    expect(labelOf('Types')).toContainElement(screen.getByText('(required)'));
    expect(button).not.toHaveTextContent('(required)');
  });

  it.each([
    ['absent', {}],
    ['passed as undefined', { term: undefined }],
  ])(
    '[IHM-15] renders no button, and the label at the root of the field, with the term %s',
    (_how, props) => {
      const { container } = render(<ConfidenceField {...props} />);

      expect(screen.queryByRole('button')).not.toBeInTheDocument();
      // The label is the first child of the field's root, with no row around it.
      expect(container).toHaveProperty(
        'innerHTML',
        expect.stringMatching(
          /^<div class="flex flex-col gap-1\.5"><label for="[^"]*" class="leading-snug font-medium">Research confidence<\/label>/u,
        ),
      );
    },
  );

  it('[IHM-15] [IHM-61] passes the WCAG 2.2 AA rules, the definition closed', async () => {
    const { container } = render(<ConfidenceField term="researchConfidence" />);

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-15] [IHM-61] passes the WCAG 2.2 AA rules, the definition shown', async () => {
    showDefinitions();
    const { container } = render(<ConfidenceField term="researchConfidence" />);

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-15] [IHM-61] [IHM-62] passes the WCAG 2.2 AA rules with an error, described by it and not by the definition', async () => {
    showDefinitions();
    const { container } = render(
      <Form
        action={() => undefined}
        errors={{ confidence: 'Choose a level.' }}
        errorSummaryTitle="The event was not saved"
      >
        <ConfidenceField term="researchConfidence" />
      </Form>,
    );

    expect(screen.getByRole('combobox')).toHaveAccessibleName('Research confidence');
    expect(screen.getByRole('combobox')).toHaveAccessibleDescription(`${HINT} Choose a level.`);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});

describe('FormField', () => {
  it('[IHM-62] names its control by its label and describes it by its hint', () => {
    render(
      <FormField name="team" label="Team" hint="The team the player plays for today.">
        <TextInput />
      </FormField>,
    );

    const team = screen.getByRole('textbox', { name: 'Team' });
    expect(team).toHaveAttribute('name', 'team');
    expect(team).toHaveAccessibleDescription('The team the player plays for today.');
    expect(team).not.toBeRequired();
  });

  it('marks a required field beside its label, and says so to screen readers through the control', () => {
    render(
      <FormField name="team" label="Team" requiredMark="(required)">
        <TextInput />
      </FormField>,
    );

    expect(screen.getByText('(required)')).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Team' })).toBeRequired();
  });

  it('gives two fields of one name, outside a form, controls of their own', () => {
    render(
      <>
        <FormField name="team" label="Current team">
          <TextInput />
        </FormField>
        <FormField name="team" label="Former team">
          <TextInput />
        </FormField>
      </>,
    );

    expect(screen.getByRole('textbox', { name: 'Current team' }).id).not.toBe(
      screen.getByRole('textbox', { name: 'Former team' }).id,
    );
  });

  it('refuses a control outside a field, which would have no label', () => {
    expect(() => render(<TextInput />)).toThrow(
      'TextInput renders only inside a FormField, which labels it.',
    );
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules', async () => {
    const { container } = render(
      <FormField
        name="team"
        label="Team"
        hint="The team the player plays for today."
        requiredMark="(required)"
      >
        <TextInput />
      </FormField>,
    );

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
