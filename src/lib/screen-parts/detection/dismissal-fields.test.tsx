import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { useActionState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { Button, Form } from '@/lib/ui';
import { assertNoBettingWords } from '@/lib/wording';

import { DismissalFields } from './dismissal-fields';
import { commentErrors, readDismissal } from './dismissal-form-data';

import type { FieldErrors } from '@/lib/ui';
import type { ReactNode } from 'react';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const SAVE = 'Dismiss the event';
const HINT = 'Required for the reason "Other", and not kept with any other.';
const REASON_MISSING = 'Choose a reason for the dismissal from the list.';
const COMMENT_MISSING = 'Write a comment: this reason requires one.';

const NO_ERRORS: FieldErrors = {};
const accept = (): FieldErrors => NO_ERRORS;

/** The errors of the reading of a form's data, as a Server Action would answer them. */
const readingErrors = (formData: FormData): FieldErrors => {
  const read = readDismissal(formData);
  return read.ok ? NO_ERRORS : read.error;
};

type DismissalFormProps = Readonly<{
  /** What the action answers to the data it receives, as a Server Action would. */
  respond?: (formData: FormData) => FieldErrors;
}>;

/** A form around the part, with the action of its screen. */
function DismissalForm({ respond = accept }: DismissalFormProps): ReactNode {
  const [errors, dispatch] = useActionState(
    (_previous: FieldErrors, formData: FormData): FieldErrors => respond(formData),
    NO_ERRORS,
  );
  return (
    <Form action={dispatch} errors={errors} errorSummaryTitle="The event was not dismissed">
      <DismissalFields />
      <Button type="submit" label={SAVE} />
    </Form>
  );
}

const reasons = () => screen.getByRole('radiogroup', { name: 'Reason' });
const reason = (name: string) => within(reasons()).getByRole('radio', { name });
const comment = () => screen.getByRole('textbox', { name: 'Comment' });

/** Fails on a betting word in `container`, or on a breach of the accessibility rules. */
async function expectSoundPart(container: HTMLElement): Promise<void> {
  expect(() => {
    assertNoBettingWords(container.textContent);
  }).not.toThrow();
  await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
}

/** Chooses the reason labeled `label`, types `typed` when there is any, and submits. */
async function dismiss(label: string, typed: string): Promise<void> {
  const user = userEvent.setup();
  await user.click(reason(label));
  await user.click(comment());
  await user.paste(typed);
  await user.click(screen.getByRole('button', { name: SAVE }));
}

describe('DismissalFields', () => {
  it('[DET-43] lists the closed list of reasons in the order of the specification, none chosen first', () => {
    render(<DismissalForm />);

    expect(
      within(reasons())
        .getAllByRole<HTMLInputElement>('radio')
        .map((radio) => [radio.value, radio.labels?.[0]?.textContent, radio.checked]),
    ).toStrictEqual([
      ['not_an_event', 'Not an event', false],
      ['no_validated_type_fits', 'Fits no validated type', false],
      ['old_fact', 'Old fact', false],
      ['non_public_or_unverifiable', 'Non-public or unverifiable information', false],
      ['duplicate_of_historical_event', 'Duplicate of a historical event', false],
      ['other', 'Other', false],
    ]);
  });

  it('[DET-43] requires a reason, and says that the comment is required for Other and kept with no other', async () => {
    const { container } = render(<DismissalForm />);

    expect(reasons()).toHaveAttribute('aria-required', 'true');
    expect(reasons()).toHaveTextContent('Reason (required)');
    expect(comment()).toHaveAccessibleDescription(HINT);
    expect(comment()).not.toBeRequired();
    await expectSoundPart(container);
  });

  it.each([
    ['Old fact', 'old_fact', 'Reported last spring.'],
    ['Other', 'other', ''],
  ])(
    '[DET-43] sends the reason %s and the comment as typed, and no other entry',
    async (label, value, typed) => {
      const respond = vi.fn<(formData: FormData) => FieldErrors>(accept);
      render(<DismissalForm respond={respond} />);

      await dismiss(label, typed);

      await waitFor(() => {
        expect(respond).toHaveBeenCalledOnce();
      });
      expect([...(respond.mock.calls[0]?.[0] ?? [])]).toStrictEqual([
        ['reason', value],
        ['comment', typed],
      ]);
    },
  );

  it('[DET-43] shows the error of a missing reason beside the reasons alone', async () => {
    const user = userEvent.setup();
    const { container } = render(<DismissalForm respond={readingErrors} />);

    await user.click(screen.getByRole('button', { name: SAVE }));

    await waitFor(() => {
      expect(reasons()).toHaveAttribute('aria-invalid', 'true');
    });
    expect(reasons()).toHaveAccessibleDescription(REASON_MISSING);
    expect(comment()).toBeValid();
    await expectSoundPart(container);
  });

  it('[DET-43] shows the error of the comment beside the comment alone, and keeps the input', async () => {
    const { container } = render(<DismissalForm respond={() => commentErrors('required')} />);

    await dismiss('Other', '');

    await waitFor(() => {
      expect(comment()).toBeInvalid();
    });
    expect(comment()).toHaveAccessibleDescription(`${HINT} ${COMMENT_MISSING}`);
    expect(reasons()).not.toHaveAttribute('aria-invalid');
    expect(reason('Other')).toBeChecked();
    await expectSoundPart(container);
  });
});
