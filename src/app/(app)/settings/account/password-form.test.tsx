import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PasswordForm } from './password-form';

import type { PasswordChangeState } from './form-input';

type Action = (previous: PasswordChangeState, formData: FormData) => Promise<PasswordChangeState>;

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const MIN_LENGTH = 12;
const CURRENT = 'current-heron-lantern-moss';
const CHOSEN = 'chosen-meadow-violet-quartz';
const SAVE = 'Save the password';
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const WRONG = 'This password is wrong: type it again.';

/** The form, rendered with `action` and the default minimum length. */
function renderForm(action: Action, minLength = MIN_LENGTH): void {
  render(<PasswordForm action={action} minLength={minLength} />);
}

/** Types both passwords and saves them. */
async function change(): Promise<void> {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Current password'), CURRENT);
  await user.type(screen.getByLabelText('New password'), CHOSEN);
  await user.click(screen.getByRole('button', { name: SAVE }));
}

describe('the password change of the account settings', () => {
  beforeEach(() => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  });

  it('[IHM-09] [TRV-60] [CL-TRV-15] asks for the current password, states the minimum length and that every other device is logged out, and offers both to the password manager', async () => {
    renderForm(vi.fn<Action>().mockResolvedValue({}));

    expect(screen.getByLabelText('Current password')).toHaveAttribute(
      'autocomplete',
      'current-password',
    );
    expect(screen.getByLabelText('New password')).toHaveAttribute('autocomplete', 'new-password');
    expect(screen.getByLabelText('New password')).toHaveAccessibleDescription(
      'Use at least 12 characters. Saving a new password logs out every other device.',
    );
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-09] [TRV-60] writes a minimum length of one in the singular', () => {
    renderForm(vi.fn<Action>().mockResolvedValue({}), 1);

    expect(screen.getByLabelText('New password')).toHaveAccessibleDescription(
      'Use at least 1 character. Saving a new password logs out every other device.',
    );
  });

  it('[IHM-09] [IHM-10] sends the current password and the new one under the names that the action reads, in the body of the form', async () => {
    const action = vi.fn<Action>().mockResolvedValue({ saved: true });
    renderForm(action);

    await change();

    expect(
      await screen.findByText('Password saved: every other device is logged out.'),
    ).toBeVisible();
    expect(action.mock.calls.map(([, formData]) => Object.fromEntries(formData))).toStrictEqual([
      { currentPassword: CURRENT, newPassword: CHOSEN },
    ]);
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-09] [TRV-61] tells a wrong current password beside its field, and keeps what was typed', async () => {
    const action = vi.fn<Action>().mockResolvedValue({ errors: { currentPassword: WRONG } });
    renderForm(action);

    await change();

    const summary = await screen.findByRole('alert', { name: 'Your password was not saved' });
    expect(within(summary).getByText(WRONG)).toBeVisible();
    expect(screen.getByLabelText('Current password')).toBeInvalid();
    expect(screen.getByLabelText('New password')).toHaveValue(CHOSEN);
    expect(
      screen.queryByText('Password saved: every other device is logged out.'),
    ).not.toBeInTheDocument();
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-09] [IHM-57] offline, is unavailable and says why, and sends nothing', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const action = vi.fn<Action>().mockResolvedValue({ saved: true });
    renderForm(action);

    await change();

    expect(screen.getByRole('button', { name: SAVE })).toHaveAccessibleDescription(OFFLINE_REASON);
    expect(action).not.toHaveBeenCalled();
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
