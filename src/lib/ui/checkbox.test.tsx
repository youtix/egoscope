import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { useActionState } from 'react';
import { describe, expect, it, onTestFinished } from 'vitest';

import { Button } from './button';
import { Checkbox } from './checkbox';
import { Form } from './form';

import type { FieldErrors } from './form-context';
import type { ReactNode } from 'react';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

/** A form whose action refuses an unchecked box. */
function Attestation(): ReactNode {
  const [errors, dispatch] = useActionState(
    (_previous: FieldErrors, formData: FormData): FieldErrors =>
      formData.get('public') === 'on' ? {} : { public: 'Confirm that the source is public.' },
    {},
  );
  return (
    <Form action={dispatch} errors={errors} errorSummaryTitle="The source was not added">
      <Checkbox
        name="public"
        label="This is public sports press"
        hint="Private newsletters and paid feeds are refused."
      />
      <Button type="submit" label="Add" />
    </Form>
  );
}

const FRAGILE_DEFINITION =
  'A verdict whose level or direction changes when the case that supports it most is set aside; the profile confidence then drops one level.';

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

/** The `<label>` of the one box on the screen. */
function boxLabel(): HTMLLabelElement | undefined {
  return screen.getByRole<HTMLInputElement>('checkbox').labels?.[0];
}

/** A box of the fragile verdicts, the first label of its glossary term. */
function FragileBox(): ReactNode {
  return (
    <Checkbox name="fragile" label="Fragile" term="fragileVerdict" hint="Fragile ones only." />
  );
}

describe('Checkbox with a glossary term', () => {
  it('[IHM-15] [CL-IHM-26] has a button named by the words, outside their label, which opens the definition of the term', () => {
    render(<FragileBox />);

    const button = screen.getByRole('button', { name: 'Fragile' });
    const definition = screen.getByText(FRAGILE_DEFINITION, { exact: true });
    const label = boxLabel();

    expect(button).toHaveAttribute('type', 'button');
    expect(button).toHaveAttribute('popovertarget', definition.id);
    expect(label).not.toContainElement(button);
    expect(label).not.toContainElement(definition);
    expect(label).toHaveClass('max-w-[calc(100%-3rem)]');
  });

  it('[IHM-62] ticks from the words, and not from the button, which takes the focus', async () => {
    const user = userEvent.setup();
    render(<FragileBox />);
    const box = screen.getByRole('checkbox', { name: 'Fragile' });
    const button = screen.getByRole('button', { name: 'Fragile' });

    await user.click(button);

    expect(box).not.toBeChecked();
    expect(button).toHaveFocus();

    await user.click(screen.getByText('Fragile', { selector: 'label > span' }));

    expect(box).toBeChecked();
  });

  it("[IHM-62] keeps the box's name the words alone, and its description the hint, while the definition shows", () => {
    showDefinitions();
    render(<FragileBox />);

    expect(screen.getByText(FRAGILE_DEFINITION)).toBeVisible();
    const box = screen.getByLabelText('Fragile');
    expect(box).toBe(screen.getByRole('checkbox'));
    expect(box).toHaveAccessibleName('Fragile');
    expect(box).toHaveAccessibleDescription('Fragile ones only.');
  });

  it('[IHM-15] renders no button, and the label at the root of the box, without a term', () => {
    const { container } = render(<Checkbox name="mute" label="Mute this source" />);

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    // The label is the first child of the box's root, with no row around it.
    expect(container).toHaveProperty(
      'innerHTML',
      expect.stringMatching(
        /^<div class="flex flex-col gap-1"><label for="[^"]*" class="flex min-h-touch cursor-pointer items-center gap-3">/u,
      ),
    );
  });

  it('[IHM-15] [IHM-61] passes the WCAG 2.2 AA rules, the definition closed, then shown', async () => {
    const { container } = render(<FragileBox />);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);

    showDefinitions();

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-15] [IHM-61] passes the WCAG 2.2 AA rules with an error, the definition shown', async () => {
    showDefinitions();
    const { container } = render(
      <Form
        action={() => undefined}
        errors={{ fragile: 'Check the box.' }}
        errorSummaryTitle="The filter was not applied"
      >
        <FragileBox />
      </Form>,
    );

    expect(screen.getByRole('checkbox')).toHaveAccessibleDescription(
      'Fragile ones only. Check the box.',
    );
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});

describe('Checkbox', () => {
  it('[IHM-62] is named by the words beside it, which a tap also checks, and described by its hint', async () => {
    const user = userEvent.setup();
    render(<Attestation />);

    const box = screen.getByRole('checkbox', { name: 'This is public sports press' });
    await user.click(screen.getByText('This is public sports press'));

    expect(box).toBeChecked();
    expect(box).toHaveAccessibleDescription('Private newsletters and paid feeds are refused.');
  });

  it('toggles with the Space key and starts checked when told', async () => {
    const user = userEvent.setup();
    render(<Checkbox name="mute" label="Mute this source" defaultChecked />);

    await user.tab();
    await user.keyboard(' ');

    expect(screen.getByRole('checkbox', { name: 'Mute this source' })).not.toBeChecked();
  });

  it('[IHM-61] writes its error beside it and says it is invalid', async () => {
    const user = userEvent.setup();
    render(<Attestation />);

    await user.click(screen.getByRole('button', { name: 'Add' }));

    const box = await screen.findByRole('checkbox', {
      description: /Confirm that the source is public/u,
    });
    expect(box).toBeInvalid();
    expect(box).toHaveAccessibleDescription(
      'Private newsletters and paid feeds are refused. Confirm that the source is public.',
    );
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules', async () => {
    const user = userEvent.setup();
    const { container } = render(<Attestation />);

    await user.click(screen.getByRole('button', { name: 'Add' }));
    await screen.findByRole('alert');

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
