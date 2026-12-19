import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { ZoneForm } from './zone-form';

import type { WrittenSchedules } from './announcement';
import type { SaveState } from './form-fields';
import type { Mock } from 'vitest';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

const OPTIONS = [
  { value: 'America/New_York', label: 'New York time, zone America/New_York' },
  { value: 'Asia/Tokyo', label: 'Tokyo time, zone Asia/Tokyo' },
  { value: 'Europe/Paris', label: 'Paris time, zone Europe/Paris' },
];
const NEW_YORK = 'New York time, zone America/New_York';
const LOT_1: WrittenSchedules = {
  'scheduler.statsUpdateTime': '15:00',
  'scheduler.statsUpdateCutoff': '20:00',
  'scheduler.purgeTime': '04:00',
  'backups.weekday': 'Monday',
  'backups.time': '05:00',
};
const LOT_1_IN_NEW_YORK = [
  'Schedule and statistics update from 15:00, with its cut-off at 20:00 New York time',
  'Data purge at 04:00 New York time',
  'Backup Monday at 05:00 New York time',
];
const REMINDER = 'The collection times set the share of tracked cases recorded before tip-off.';
const CHANGE = 'Change the time zone';
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
// The version of the zone in force that the screen read.
const SHOWN_VERSION = 3;

type Action = (previous: SaveState, formData: FormData) => Promise<SaveState>;

/** The fields that each call of `action` sent. */
const sent = (action: Mock<Action>) =>
  action.mock.calls.map(([, formData]) => Object.fromEntries(formData));

/** The zone form, Paris time in force, with `preselected` chosen at first. */
function renderForm(
  action: Action,
  { preselected = 'Europe/Paris', schedules = LOT_1 } = {},
): ReturnType<typeof render> {
  return render(
    <ZoneForm
      action={action}
      zone={{ value: 'Europe/Paris', version: SHOWN_VERSION }}
      options={OPTIONS}
      preselected={preselected}
      schedules={schedules}
    />,
  );
}

/** Chooses New York time and opens the announcement. */
async function announceNewYork(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await user.selectOptions(screen.getByRole('combobox', { name: 'Time zone' }), NEW_YORK);
  await user.click(screen.getByRole('button', { name: CHANGE }));
  return screen.findByRole('alertdialog', { name: 'Change the time zone to New York time?' });
}

/** The device losing its connection, as the browser says it. */
function goOffline(): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  act(() => {
    globalThis.dispatchEvent(new Event('offline'));
  });
}

describe('ZoneForm', () => {
  it('[IHM-14] shows the zone in force chosen, and opens no announcement until another zone is chosen', async () => {
    const { container } = renderForm(vi.fn<Action>());

    expect(screen.getByRole('combobox', { name: 'Time zone' })).toHaveValue('Europe/Paris');
    expect(screen.getByRole('button', { name: CHANGE })).toBeDisabled();
    expect(screen.getByRole('button', { name: CHANGE })).toHaveAccessibleDescription(
      'Choose another zone to change it.',
    );
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-14] [CL-IHM-05] opens no announcement for the zone in force listed under an alias, and saves nothing', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>();
    render(
      <ZoneForm
        action={action}
        zone={{ value: 'Asia/Kolkata', version: SHOWN_VERSION }}
        options={[
          { value: 'Asia/Calcutta', label: 'Calcutta time, zone Asia/Calcutta' },
          { value: 'Europe/Paris', label: 'Paris time, zone Europe/Paris' },
        ]}
        preselected="Asia/Calcutta"
        schedules={LOT_1}
      />,
    );
    const change = screen.getByRole('button', { name: CHANGE });

    expect(change).toBeDisabled();
    expect(change).toHaveAccessibleDescription('Choose another zone to change it.');
    await user.click(change);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(action).not.toHaveBeenCalled();
  });

  it('[TRV-27] [CL-IHM-04] announces each clock time of the scheduled tasks in the chosen zone, before any save', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>();
    renderForm(action);

    const dialog = await announceNewYork(user);

    expect(
      within(dialog).getByText(
        'The scheduled tasks move with the zone and keep their clock times:',
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toStrictEqual(LOT_1_IN_NEW_YORK);
    expect(within(dialog).queryByText(REMINDER)).not.toBeInTheDocument();
    expect(action).not.toHaveBeenCalled();
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[CA-TRV-40] [CL-TRV-09] names both collection times in Lot 2, and recalls what they set', async () => {
    const user = userEvent.setup();
    renderForm(vi.fn<Action>(), {
      schedules: { ...LOT_1, 'collection.times': '16:30 and 23:00' },
    });

    const dialog = await announceNewYork(user);

    expect(
      within(dialog)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toStrictEqual([
      ...LOT_1_IN_NEW_YORK,
      'News collection at 16:30 and 23:00 New York time',
      'Event detection after each news collection',
    ]);
    expect(within(dialog).getByText(REMINDER)).toBeInTheDocument();
  });

  it('[TRV-27] [CL-IHM-05] saves nothing when the announcement is canceled', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>();
    renderForm(action);
    await announceNewYork(user);

    await user.click(screen.getByRole('button', { name: 'Keep the current time zone' }));

    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(action).not.toHaveBeenCalled();
  });

  it('[IHM-14] [CL-IHM-18] saves the chosen zone on confirmation only, with the version the screen read', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>().mockResolvedValue({ saved: true });
    renderForm(action);
    await announceNewYork(user);

    await user.click(screen.getByRole('button', { name: 'Save the new time zone' }));

    expect(await screen.findByText('Time zone saved')).toBeInTheDocument();
    expect(sent(action)).toStrictEqual([
      { zone: 'America/New_York', version: String(SHOWN_VERSION) },
    ]);
  });

  it('[CL-IHM-05] opens the announcement of the zone the offer proposed, chosen at first', async () => {
    const user = userEvent.setup();
    renderForm(vi.fn<Action>(), { preselected: 'America/New_York' });

    expect(screen.getByRole('combobox', { name: 'Time zone' })).toHaveValue('America/New_York');
    await user.click(screen.getByRole('button', { name: CHANGE }));

    expect(
      await screen.findByRole('alertdialog', { name: 'Change the time zone to New York time?' }),
    ).toBeInTheDocument();
  });

  it("[CL-IHM-18] shows the zone changed elsewhere beside the owner's kept choice, and sends its version next", async () => {
    const user = userEvent.setup();
    const action = vi
      .fn<Action>()
      .mockResolvedValueOnce({
        current: { value: 'Asia/Tokyo', version: 4, written: 'Tokyo time' },
      })
      .mockResolvedValueOnce({ saved: true });
    renderForm(action);
    await announceNewYork(user);

    await user.click(screen.getByRole('button', { name: 'Save the new time zone' }));

    const notice = await screen.findByRole('alert');
    expect(within(notice).getByText('Changed elsewhere')).toBeInTheDocument();
    expect(within(notice).getByText('Tokyo time')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Time zone' })).toHaveValue('America/New_York');
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);

    await user.click(screen.getByRole('button', { name: CHANGE }));
    await user.click(await screen.findByRole('button', { name: 'Save the new time zone' }));

    await screen.findByText('Time zone saved');
    expect(sent(action)).toStrictEqual([
      { zone: 'America/New_York', version: String(SHOWN_VERSION) },
      { zone: 'America/New_York', version: '4' },
    ]);
  });

  it('[CL-IHM-18] keeps the zone changed elsewhere and its version through a later refusal, until a save succeeds', async () => {
    const user = userEvent.setup();
    const action = vi
      .fn<Action>()
      .mockResolvedValueOnce({
        current: { value: 'Asia/Tokyo', version: 4, written: 'Tokyo time' },
      })
      .mockResolvedValueOnce({ errors: { zone: 'Choose a time zone from the list.' } })
      .mockResolvedValueOnce({ saved: true });
    renderForm(action);
    await announceNewYork(user);
    await user.click(screen.getByRole('button', { name: 'Save the new time zone' }));
    await screen.findByText('Changed elsewhere');

    await user.click(screen.getByRole('button', { name: CHANGE }));
    await user.click(await screen.findByRole('button', { name: 'Save the new time zone' }));

    expect(await screen.findAllByText('Choose a time zone from the list.')).not.toHaveLength(0);
    expect(screen.getByText('Changed elsewhere')).toBeInTheDocument();
    expect(screen.getByText('Tokyo time')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: CHANGE }));
    await user.click(await screen.findByRole('button', { name: 'Save the new time zone' }));

    await screen.findByText('Time zone saved');
    expect(screen.queryByText('Changed elsewhere')).not.toBeInTheDocument();
    expect(sent(action)).toStrictEqual([
      { zone: 'America/New_York', version: String(SHOWN_VERSION) },
      { zone: 'America/New_York', version: '4' },
      { zone: 'America/New_York', version: '4' },
    ]);
  });

  it('[CL-IHM-18] shows the zone changed elsewhere a second time in place of the first, and sends its version next', async () => {
    const user = userEvent.setup();
    const action = vi
      .fn<Action>()
      .mockResolvedValueOnce({
        current: { value: 'Asia/Tokyo', version: 4, written: 'Tokyo time' },
      })
      .mockResolvedValueOnce({
        current: { value: 'Europe/Berlin', version: 6, written: 'Berlin time' },
      })
      .mockResolvedValueOnce({ saved: true });
    renderForm(action);
    await announceNewYork(user);
    await user.click(screen.getByRole('button', { name: 'Save the new time zone' }));
    await screen.findByText('Tokyo time');

    await user.click(screen.getByRole('button', { name: CHANGE }));
    await user.click(await screen.findByRole('button', { name: 'Save the new time zone' }));

    await screen.findByText('Berlin time');
    expect(within(screen.getByRole('alert')).getByText('Berlin time')).toBeInTheDocument();
    expect(screen.queryByText('Tokyo time')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: CHANGE }));
    await user.click(await screen.findByRole('button', { name: 'Save the new time zone' }));

    await screen.findByText('Time zone saved');
    expect(sent(action)).toStrictEqual([
      { zone: 'America/New_York', version: String(SHOWN_VERSION) },
      { zone: 'America/New_York', version: '4' },
      { zone: 'America/New_York', version: '6' },
    ]);
  });

  it('[CL-IHM-18] opens no announcement for the zone that now stands, changed elsewhere', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>().mockResolvedValue({
      current: { value: 'America/New_York', version: 4, written: 'New York time' },
    });
    renderForm(action);
    await announceNewYork(user);

    await user.click(screen.getByRole('button', { name: 'Save the new time zone' }));

    await screen.findByRole('alert');
    expect(screen.getByRole('button', { name: CHANGE })).toHaveAccessibleDescription(
      'Choose another zone to change it.',
    );
  });

  it('[IHM-14] shows the refusal of the zone in its field and in the summary', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>().mockResolvedValue({
      errors: { zone: 'Choose a time zone from the list.' },
      message: 'The app cannot save this setting right now: try again in a few minutes.',
    });
    renderForm(action);
    await announceNewYork(user);

    await user.click(screen.getByRole('button', { name: 'Save the new time zone' }));

    const summary = await screen.findByRole('alert', { name: 'The time zone was not saved' });
    expect(summary).toHaveTextContent(
      'The app cannot save this setting right now: try again in a few minutes.',
    );
    expect(screen.getByRole('combobox', { name: 'Time zone' })).toHaveAccessibleDescription(
      'Choose a time zone from the list.',
    );
  });

  it('[IHM-58] [IHM-14] offline, says why the announcement is unavailable, and sends nothing', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>();
    const { container } = renderForm(action, { preselected: 'America/New_York' });

    goOffline();
    await user.click(screen.getByRole('button', { name: CHANGE }));

    expect(screen.getByRole('button', { name: CHANGE })).toBeDisabled();
    expect(screen.getByRole('button', { name: CHANGE })).toHaveAccessibleDescription(
      OFFLINE_REASON,
    );
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(action).not.toHaveBeenCalled();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
