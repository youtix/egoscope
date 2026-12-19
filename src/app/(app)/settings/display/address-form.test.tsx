import { act, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { AddressForm } from './address-form';

import type { SaveState } from './form-fields';
import type { Mock } from 'vitest';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

const LABEL = 'Research tool address';
const HINT =
  'Optional: the https address of the research tool you use, which a backtest request opens. Leave the field empty to have none.';
const SAVE = 'Save the address';
const BOUNDS =
  'Research tool address accepts empty, or an https address of at most 2,000 characters.';
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const SHOWN_VERSION = 2;

type Action = (previous: SaveState, formData: FormData) => Promise<SaveState>;

/** The fields that each call of `action` sent. */
const sent = (action: Mock<Action>) =>
  action.mock.calls.map(([, formData]) => Object.fromEntries(formData));

/** The address form, with `value` in force. */
function renderForm(action: Action, value = ''): ReturnType<typeof render> {
  return render(<AddressForm action={action} address={{ value, version: SHOWN_VERSION }} />);
}

describe('AddressForm', () => {
  it('[IHM-44] offers an optional address, empty at first, with no tool preset, suggested or named', async () => {
    const { container } = renderForm(vi.fn<Action>());

    const field = screen.getByRole('textbox', { name: LABEL });
    expect(field).toHaveValue('');
    expect(field).not.toHaveAttribute('placeholder');
    expect(field).toHaveAccessibleDescription(HINT);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-44] [CL-IHM-18] sends the address typed, with the version the screen read, and says it is saved', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>().mockResolvedValue({ saved: true });
    renderForm(action);

    await user.type(screen.getByRole('textbox', { name: LABEL }), 'https://research.example');
    await user.click(screen.getByRole('button', { name: SAVE }));

    expect(await screen.findByText('Research tool address saved')).toBeInTheDocument();
    expect(sent(action)).toStrictEqual([
      { address: 'https://research.example', version: String(SHOWN_VERSION) },
    ]);
  });

  it('[IHM-44] sends an emptied field, which clears the address in force', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>().mockResolvedValue({ saved: true });
    renderForm(action, 'https://research.example');

    await user.clear(screen.getByRole('textbox', { name: LABEL }));
    await user.click(screen.getByRole('button', { name: SAVE }));

    expect(await screen.findByText('Research tool address saved')).toBeInTheDocument();
    expect(sent(action)).toStrictEqual([{ address: '', version: String(SHOWN_VERSION) }]);
  });

  it('[IHM-44] [CL-TRV-16] shows the refusal with its bounds in the field, and keeps what was typed', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>().mockResolvedValue({ errors: { address: BOUNDS } });
    const { container } = renderForm(action);

    await user.type(screen.getByRole('textbox', { name: LABEL }), 'http://research.example');
    await user.click(screen.getByRole('button', { name: SAVE }));

    expect(
      await screen.findByRole('alert', { name: 'The research tool address was not saved' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: LABEL })).toHaveAccessibleDescription(
      `${HINT} ${BOUNDS}`,
    );
    expect(screen.getByRole('textbox', { name: LABEL })).toHaveValue('http://research.example');
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it.each([
    ['an address', 'https://research.example/elsewhere', 'https://research.example/elsewhere'],
    ['no address', '', 'none'],
  ])(
    "[CL-IHM-18] shows %s changed elsewhere beside the owner's kept input, and sends its version next",
    async (_, current, shown) => {
      const user = userEvent.setup();
      const action = vi
        .fn<Action>()
        .mockResolvedValueOnce({ current: { value: current, version: 5, written: shown } })
        .mockResolvedValueOnce({ saved: true });
      renderForm(action, 'https://research.example/before');
      const field = screen.getByRole('textbox', { name: LABEL });
      await user.clear(field);
      await user.type(field, 'https://research.example/mine');

      await user.click(screen.getByRole('button', { name: SAVE }));

      const notice = await screen.findByRole('alert');
      expect(within(notice).getByText('Changed elsewhere')).toBeInTheDocument();
      expect(within(notice).getByText(shown)).toBeInTheDocument();
      expect(field).toHaveValue('https://research.example/mine');
      await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);

      await user.click(screen.getByRole('button', { name: SAVE }));

      await screen.findByText('Research tool address saved');
      expect(sent(action).map(({ version }) => version)).toStrictEqual([
        String(SHOWN_VERSION),
        '5',
      ]);
    },
  );

  it('[IHM-58] [IHM-44] offline, says why the address cannot be saved, and sends nothing', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>();
    const { container } = renderForm(action);

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => {
      globalThis.dispatchEvent(new Event('offline'));
    });
    await user.click(screen.getByRole('button', { name: SAVE }));

    expect(screen.getByRole('button', { name: SAVE })).toBeDisabled();
    expect(screen.getByRole('button', { name: SAVE })).toHaveAccessibleDescription(OFFLINE_REASON);
    expect(action).not.toHaveBeenCalled();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
