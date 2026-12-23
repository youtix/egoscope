import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { ParameterEditor } from './parameter-editor';

import type { ParameterEditorProps } from './parameter-editor';
import type { SaveState } from './schema';
import type { Mock } from 'vitest';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const PROFILES = 'After this change, all profiles will be recalculated.';
const MAX_ACTIVE = 'Maximum active players';
const POSSIBLE = 'Verdict thresholds — signal-to-noise for "possible"';
const BOUNDS = 'Maximum active players accepts 1 to 100.';
const ALREADY_DEFAULT = 'The value in force is already the default.';
// The version of the setting that the screen read.
const SHOWN_VERSION = 3;

type Action = (previous: SaveState, formData: FormData) => Promise<SaveState>;

/** The fields that each call of `action` sent. */
const sent = (action: Mock<Action>) =>
  action.mock.calls.map(([, formData]) => Object.fromEntries(formData));

/** The editor of the maximum of active players, 30 in force, with these props changed. */
function editorProps(changes: Partial<ParameterEditorProps> = {}): ParameterEditorProps {
  return {
    parameterKey: 'players.maxActive',
    label: MAX_ACTIVE,
    allowed: '1 to 100',
    input: { kind: 'integer', min: 1, max: 100 },
    formValues: ['30'],
    version: SHOWN_VERSION,
    isAtDefault: true,
    consequence: undefined,
    save: vi.fn<Action>().mockResolvedValue({ saved: true }),
    restore: vi.fn<Action>().mockResolvedValue({ saved: true }),
    ...changes,
  };
}

/** The editor of the "possible" signal-to-noise threshold, a calculation parameter, 2.5 in force. */
function calculationProps(changes: Partial<ParameterEditorProps> = {}): ParameterEditorProps {
  return editorProps({
    parameterKey: 'sensitivity.possibleSignalToNoise',
    label: POSSIBLE,
    allowed: '0.1 to 10, in steps of 0.1',
    input: { kind: 'decimal', min: 0.1, max: 10, step: 0.1 },
    formValues: ['2.5'],
    isAtDefault: false,
    consequence: PROFILES,
    ...changes,
  });
}

/** Types `value` in place of the value of the field named `name`. */
async function typeValue(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
  value: string,
): Promise<void> {
  const field = screen.getByRole('textbox', { name });
  await user.clear(field);
  await user.type(field, value);
}

/** The device losing its connection, as the browser says it. */
function goOffline(): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  act(() => {
    globalThis.dispatchEvent(new Event('offline'));
  });
}

describe('ParameterEditor', () => {
  it('[TRV-35] saves the value typed with the key and the version shown, and says it was saved', async () => {
    const user = userEvent.setup();
    const props = editorProps();
    const { container } = render(<ParameterEditor {...props} />);

    await typeValue(user, MAX_ACTIVE, '25');
    await user.click(screen.getByRole('button', { name: 'Save the value' }));

    expect(await screen.findByText('Value saved: it applies from its next use.')).toBeVisible();
    expect(sent(vi.mocked(props.save))).toStrictEqual([
      { value: '25', key: 'players.maxActive', version: String(SHOWN_VERSION) },
    ]);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TRV-35] [CL-TRV-12] says why there is nothing to restore while the value in force is the default', async () => {
    const user = userEvent.setup();
    const props = editorProps();
    const { container } = render(<ParameterEditor {...props} />);
    const restore = screen.getByRole('button', { name: 'Restore default' });

    expect(restore).toBeDisabled();
    expect(restore).toHaveAccessibleDescription(ALREADY_DEFAULT);
    await user.click(restore);
    expect(props.restore).not.toHaveBeenCalled();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-37] says why there is nothing to restore for a calculation parameter at its default', async () => {
    const user = userEvent.setup();
    const props = calculationProps({ isAtDefault: true });
    render(<ParameterEditor {...props} />);
    const restore = screen.getByRole('button', { name: 'Restore default' });

    expect(restore).toBeDisabled();
    expect(restore).toHaveAccessibleDescription(ALREADY_DEFAULT);
    await user.click(restore);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('[CA-TRV-11] [CL-TRV-16] shows the refusal of a value beside its field with the allowed values, and keeps the input', async () => {
    const user = userEvent.setup();
    const props = editorProps({
      save: vi.fn<Action>().mockResolvedValue({ errors: { value: BOUNDS } }),
    });
    const { container } = render(<ParameterEditor {...props} />);

    await typeValue(user, MAX_ACTIVE, '500');
    await user.click(screen.getByRole('button', { name: 'Save the value' }));

    const field = screen.getByRole('textbox', { name: MAX_ACTIVE });
    await waitFor(() => {
      expect(field).toHaveAccessibleDescription(`1 to 100 ${BOUNDS}`);
    });
    expect(field).toHaveValue('500');
    expect(screen.getByRole('alert', { name: 'The value was not saved' })).toBeVisible();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-37] [CL-IHM-12] [CL-TRV-17] asks the confirmation that states the consequence before it saves a calculation parameter', async () => {
    const user = userEvent.setup();
    const props = calculationProps();
    render(<ParameterEditor {...props} />);

    await typeValue(user, POSSIBLE, '3');
    await user.click(screen.getByRole('button', { name: 'Save the value' }));
    const dialog = await screen.findByRole('alertdialog', {
      name: `Save the new value of ${POSSIBLE}?`,
    });

    expect(dialog).toHaveAccessibleDescription(PROFILES);
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    await user.click(within(dialog).getByRole('button', { name: 'Keep the current value' }));
    expect(props.save).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Save the value' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Save and recalculate',
      }),
    );

    await waitFor(() => {
      expect(sent(vi.mocked(props.save))).toStrictEqual([
        { value: '3', key: 'sensitivity.possibleSignalToNoise', version: String(SHOWN_VERSION) },
      ]);
    });
  });

  it('[TRV-35] [IHM-37] restores the default of a calculation parameter behind its confirmation', async () => {
    const user = userEvent.setup();
    const props = calculationProps();
    render(<ParameterEditor {...props} />);

    await user.click(screen.getByRole('button', { name: 'Restore default' }));
    const dialog = await screen.findByRole('alertdialog', {
      name: `Restore the default of ${POSSIBLE}?`,
    });
    await user.click(within(dialog).getByRole('button', { name: 'Restore and recalculate' }));

    expect(
      await screen.findByText('Default restored: it applies from its next use.'),
    ).toBeVisible();
    expect(sent(vi.mocked(props.restore))).toStrictEqual([
      { key: 'sensitivity.possibleSignalToNoise', version: String(SHOWN_VERSION) },
    ]);
    expect(props.save).not.toHaveBeenCalled();
  });

  it('[TRV-35] [CL-TRV-12] restores the default of a parameter without effect on the calculations at once, and shows a refusal of it', async () => {
    const user = userEvent.setup();
    const refusal = 'Indicative minimum of players accepts 0 to 100. Maximum active players is 10.';
    const props = editorProps({
      isAtDefault: false,
      restore: vi.fn<Action>().mockResolvedValue({ message: refusal }),
    });
    render(<ParameterEditor {...props} />);

    await user.click(screen.getByRole('button', { name: 'Restore default' }));

    expect(
      await screen.findByRole('alert', { name: 'The default was not restored' }),
    ).toHaveTextContent(refusal);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(sent(vi.mocked(props.restore))).toStrictEqual([
      { key: 'players.maxActive', version: String(SHOWN_VERSION) },
    ]);
  });

  it('[CL-IHM-18] shows the setting changed elsewhere as it now stands, beside the kept input', async () => {
    const user = userEvent.setup();
    const save = vi
      .fn<Action>()
      .mockResolvedValue({ current: { version: 7, written: '42 players' } });
    const { container } = render(<ParameterEditor {...editorProps({ save })} />);

    await typeValue(user, MAX_ACTIVE, '25');
    await user.click(screen.getByRole('button', { name: 'Save the value' }));

    expect(await screen.findByText('42 players')).toBeVisible();
    expect(screen.getByText('Changed elsewhere')).toBeVisible();
    expect(screen.getByRole('textbox', { name: MAX_ACTIVE })).toHaveValue('25');
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[CL-IHM-18] sends the version of the setting changed elsewhere until a save succeeds, then shows it no more', async () => {
    const user = userEvent.setup();
    const save = vi
      .fn<Action>()
      .mockResolvedValueOnce({ current: { version: 7, written: '42 players' } })
      .mockResolvedValueOnce({ errors: { value: BOUNDS } })
      .mockResolvedValueOnce({ saved: true });
    render(<ParameterEditor {...editorProps({ save })} />);

    await typeValue(user, MAX_ACTIVE, '25');
    await user.click(screen.getByRole('button', { name: 'Save the value' }));
    await screen.findByText('42 players');
    await user.click(screen.getByRole('button', { name: 'Save the value' }));
    await screen.findByRole('alert', { name: 'The value was not saved' });
    expect(screen.getByText('42 players')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Save the value' }));

    expect(await screen.findByText('Value saved: it applies from its next use.')).toBeVisible();
    expect(sent(save).map((fields) => fields['version'])).toStrictEqual(['3', '7', '7']);
    expect(screen.queryByText('42 players')).not.toBeInTheDocument();
  });

  it('[CL-IHM-18] sends the version that the screen read after a save of the other form, newer than that of a refused restore', async () => {
    const user = userEvent.setup();
    const props = editorProps({
      isAtDefault: false,
      restore: vi
        .fn<Action>()
        .mockResolvedValueOnce({ current: { version: 7, written: '42 players' } })
        .mockResolvedValueOnce({ saved: true }),
    });
    const { rerender } = render(<ParameterEditor {...props} />);

    await user.click(screen.getByRole('button', { name: 'Restore default' }));
    await screen.findByText('42 players');
    await typeValue(user, MAX_ACTIVE, '25');
    await user.click(screen.getByRole('button', { name: 'Save the value' }));
    await screen.findByText('Value saved: it applies from its next use.');
    rerender(<ParameterEditor {...props} version={8} formValues={['25']} />);
    await user.click(screen.getByRole('button', { name: 'Restore default' }));

    expect(
      await screen.findByText('Default restored: it applies from its next use.'),
    ).toBeVisible();
    expect(sent(vi.mocked(props.restore)).map((fields) => fields['version'])).toStrictEqual([
      '3',
      '8',
    ]);
  });

  it('[TRV-35] shows the value read again once the screen reads a new version of the setting', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<ParameterEditor {...editorProps()} />);

    await typeValue(user, MAX_ACTIVE, '25');
    rerender(<ParameterEditor {...editorProps({ version: 4, formValues: ['40'] })} />);

    expect(screen.getByRole('textbox', { name: MAX_ACTIVE })).toHaveValue('40');
  });

  it('[IHM-58] offline, disables the save and the restore with the reason, and sends nothing', async () => {
    const user = userEvent.setup();
    const props = editorProps({ isAtDefault: false });
    const { container } = render(<ParameterEditor {...props} />);

    goOffline();

    for (const name of ['Save the value', 'Restore default']) {
      expect(screen.getByRole('button', { name })).toBeDisabled();
      expect(screen.getByRole('button', { name })).toHaveAccessibleDescription(OFFLINE_REASON);
    }
    await user.type(screen.getByRole('textbox', { name: MAX_ACTIVE }), '{Enter}');
    expect(props.save).not.toHaveBeenCalled();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-58] [IHM-37] offline, disables the confirmations of a calculation parameter with the reason', async () => {
    const user = userEvent.setup();
    const props = calculationProps();
    render(<ParameterEditor {...props} />);

    goOffline();

    for (const name of ['Save the value', 'Restore default']) {
      const trigger = screen.getByRole('button', { name });
      expect(trigger).toBeDisabled();
      expect(trigger).toHaveAccessibleDescription(OFFLINE_REASON);
      await user.click(trigger);
    }
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(props.save).not.toHaveBeenCalled();
    expect(props.restore).not.toHaveBeenCalled();
  });
});
