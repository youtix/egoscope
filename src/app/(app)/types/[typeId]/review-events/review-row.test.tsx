import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { definition } from '@/lib/wording';

import { ReviewRow } from './review-row';

import type { ReviewState, ReviewTarget } from './actions';
import type { CurrentEvent, ShownEvent } from './review-facts';
import type { SelectOption } from '@/lib/ui';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const TYPE_ID = 'media-storm';
const EVENT_ID = 7;
const VERSION = 3;
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const IDLE: ReviewState = { status: 'idle' };
const UNAVAILABLE = 'The choice cannot be saved right now: try again in a few minutes.';
const FEUD: SelectOption = { value: 'locker-room-feud', label: 'Locker room feud' };
const LOCAL: SelectOption = { value: 'local-trade-saga', label: 'Local trade saga' };
const DESCRIPTION = 'Every outlet writes about his trade request.';

/** The event of the row: to requalify unless `mark` says otherwise. */
const eventOf = (mark: ShownEvent['mark'] = 'to_requalify'): ShownEvent => ({
  eventId: EVENT_ID,
  playerName: 'Ilario Venkman',
  href: '/events/7',
  mark,
  version: VERSION,
  referenceDate: 'Wed 20 Nov 2024',
  sheetVersion: '1',
  description: DESCRIPTION,
});

/** The row, its action answering each attempt with the next of `answers`, and what it received. */
function shown(
  options: Readonly<{
    mark?: ShownEvent['mark'];
    targets?: readonly SelectOption[];
    isFirst?: boolean;
  }>,
  ...answers: readonly ReviewState[]
) {
  const sent: Readonly<{ target: ReviewTarget; choice: unknown; type: unknown }>[] = [];
  const action = vi.fn(async (target: ReviewTarget, _previous: ReviewState, data: FormData) => {
    sent.push({ target, choice: data.get('choice'), type: data.get('target') });
    await Promise.resolve();
    return answers[sent.length - 1] ?? IDLE;
  });
  render(
    <ReviewRow
      action={action}
      typeId={TYPE_ID}
      event={eventOf(options.mark)}
      targets={options.targets ?? [FEUD]}
      isFirst={options.isFirst ?? true}
    />,
  );
  return sent;
}

/** The device losing or finding its connection, as the browser says it. */
function connection(isOnline: boolean): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(isOnline);
  act(() => {
    globalThis.dispatchEvent(new Event(isOnline ? 'online' : 'offline'));
  });
}

/** The WCAG 2.2 AA violations of the page. */
async function violations(): Promise<readonly unknown[]> {
  const results = await axe.run(document.body, WCAG_22_AA);
  return results.violations;
}

/** Opens Erase and agrees to both questions. */
async function eraseForGood(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByRole('button', { name: 'Erase the event' }));
  const first = await screen.findByRole('alertdialog', { name: 'Erase this event?' });
  expect(first).toHaveAccessibleDescription(
    'The event and its case are erased for good, and the erasure is counted on the type sheet of this version.',
  );
  await user.click(within(first).getByRole('button', { name: 'Continue erasing' }));
  const second = await screen.findByRole('alertdialog', { name: 'Erase this event for good?' });
  await user.click(within(second).getByRole('button', { name: 'Erase the event for good' }));
}

/** The answer to a choice refused because the event changed meanwhile, showing it as `current`. */
const changedTo = (current: Partial<CurrentEvent>): ReviewState => ({
  status: 'changed_elsewhere',
  message: 'This was changed elsewhere meanwhile.',
  current: {
    version: VERSION + 2,
    mark: 'to_requalify',
    referenceDate: 'Wed 20 Nov 2024',
    sheetVersion: '1',
    description: 'Every outlet writes about his trade request and his agent.',
    ...current,
  },
});

describe('a row of the events to review', () => {
  it('[TAX-25] [TAX-23] [IHM-15] shows the player, the mark, the reference date, the sheet version with its definition and the description', async () => {
    shown({});

    expect({
      player: screen.getByRole('heading', { level: 2 }).textContent,
      terms: screen.getAllByRole('term').map((term) => term.textContent),
      facts: screen.getAllByRole('definition').map((fact) => fact.textContent),
      link: screen.getByRole('link', { name: 'Read the event' }).getAttribute('href'),
    }).toStrictEqual({
      player: 'Ilario Venkman',
      // The first sheet version opens its definition, which the page holds beside its label.
      terms: ['Reference date', `Sheet version${definition('sheetVersion').text}`],
      facts: ['Wed 20 Nov 2024', '1'],
      link: '/events/7',
    });
    expect(screen.getByText('To requalify')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sheet version' })).toBeInTheDocument();
    expect(screen.getByText(DESCRIPTION)).toBeInTheDocument();
    await expect(violations()).resolves.toStrictEqual([]);
  });

  it('[IHM-15] writes the term plainly on a later row', () => {
    shown({ isFirst: false });

    expect(screen.queryByRole('button', { name: 'Sheet version' })).not.toBeInTheDocument();
    expect(screen.getByText('Sheet version')).toBeInTheDocument();
  });

  it('[TAX-25] [CL-TAX-07] keeps an event that conforms, at the version the list showed', async () => {
    const user = userEvent.setup();
    const sent = shown({});

    expect(screen.getAllByRole('radio').map((radio) => radio.getAttribute('value'))).toStrictEqual([
      'conforms',
      'reassigned',
    ]);
    await user.click(screen.getByRole('radio', { name: 'Conforms to the new version' }));
    await user.click(screen.getByRole('button', { name: 'Save the choice' }));

    await waitFor(() => {
      expect(sent).toStrictEqual([
        {
          target: { typeId: TYPE_ID, eventId: EVENT_ID, expectedVersion: VERSION },
          choice: 'conforms',
          type: '',
        },
      ]);
    });
  });

  it('[TAX-25] [CL-TAX-20] gives an event another type, and shows a refused target beside its field with the input kept', async () => {
    const user = userEvent.setup();
    const message = 'This type is no longer validated: choose another one.';
    const sent = shown({}, { status: 'failed', message, fieldErrors: { target: [message] } });

    await user.click(screen.getByRole('radio', { name: 'Reassigned to another validated type' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Validated type' }), FEUD.value);
    await user.click(screen.getByRole('button', { name: 'Save the choice' }));

    const field = await screen.findByRole('combobox', { name: 'Validated type' });
    await waitFor(() => {
      expect(field).toHaveAccessibleDescription(message);
    });
    expect(sent.map(({ choice, type }) => ({ choice, type }))).toStrictEqual([
      { choice: 'reassigned', type: FEUD.value },
    ]);
    expect(field).toHaveValue(FEUD.value);
    expect(
      screen.getByRole('radio', { name: 'Reassigned to another validated type' }),
    ).toBeChecked();
    await expect(violations()).resolves.toStrictEqual([]);
  });

  it('[TAX-25] offers no reassignment without another validated research type, and says why', () => {
    shown({ targets: [] });

    expect(screen.getAllByRole('radio').map((radio) => radio.getAttribute('value'))).toStrictEqual([
      'conforms',
    ]);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(
      screen.getByText(
        'No other validated research type can take this event: it conforms, or it is erased.',
      ),
    ).toBeInTheDocument();
  });

  it('[TAX-25] [CL-TAX-09] erases an event that does not conform after two questions, and shows a failure on its own form', async () => {
    const user = userEvent.setup();
    const sent = shown({}, { status: 'failed', message: UNAVAILABLE, fieldErrors: {} });

    expect(screen.getByRole('heading', { level: 3, name: 'Does not conform' })).toBeInTheDocument();
    await eraseForGood(user);

    await waitFor(() => {
      expect(sent).toStrictEqual([
        {
          target: { typeId: TYPE_ID, eventId: EVENT_ID, expectedVersion: VERSION },
          choice: 'non_conforming',
          type: null,
        },
      ]);
    });
    // The failure shows once, on the form of the erasure, never on the one that keeps the event.
    await expect(screen.findAllByText(UNAVAILABLE)).resolves.toHaveLength(1);
    await expect(violations()).resolves.toStrictEqual([]);
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules with a question open', async () => {
    const user = userEvent.setup();
    shown({});

    await user.click(screen.getByRole('button', { name: 'Erase the event' }));
    await screen.findByRole('alertdialog', { name: 'Erase this event?' });

    await expect(violations()).resolves.toStrictEqual([]);
  });

  it('[IHM-57] [IHM-58] offline, the choices are unavailable and say why, and nothing is sent', async () => {
    const user = userEvent.setup();
    const sent = shown({});

    connection(false);
    const erase = screen.getByRole('button', { name: 'Erase the event' });
    const save = screen.getByRole('button', { name: 'Save the choice' });

    expect(erase).toBeDisabled();
    expect(erase).toHaveAccessibleDescription(OFFLINE_REASON);
    expect(save).toBeDisabled();
    await user.click(erase);
    await user.click(save);
    expect(sent).toStrictEqual([]);
    await expect(violations()).resolves.toStrictEqual([]);
    connection(true);
  });

  it('[CL-IHM-18] shows the event as it now stands after a choice refused as stale, and settles that version next', async () => {
    const user = userEvent.setup();
    const sent = shown({}, changedTo({}));

    await user.click(screen.getByRole('radio', { name: 'Conforms to the new version' }));
    await user.click(screen.getByRole('button', { name: 'Save the choice' }));

    expect(
      await screen.findByText('Every outlet writes about his trade request and his agent.'),
    ).toBeInTheDocument();
    expect(screen.getByText('This was changed elsewhere meanwhile.')).toBeInTheDocument();
    await expect(violations()).resolves.toStrictEqual([]);
    await user.click(screen.getByRole('button', { name: 'Save the choice' }));

    await waitFor(() => {
      expect(sent.map(({ target }) => target.expectedVersion)).toStrictEqual([
        VERSION,
        VERSION + 2,
      ]);
    });
  });

  it('[CL-IHM-18] offers no choice once the event, as it now stands, is settled', async () => {
    const user = userEvent.setup();
    shown({}, changedTo({ mark: null }));

    await user.click(screen.getByRole('radio', { name: 'Conforms to the new version' }));
    await user.click(screen.getByRole('button', { name: 'Save the choice' }));

    expect(
      await screen.findByText('Every outlet writes about his trade request and his agent.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Erase the event' })).not.toBeInTheDocument();
  });

  it('[TAX-29] [CL-TAX-22] gives an event of a split type one of the new types, or erases it when it fits none', async () => {
    const user = userEvent.setup();
    const sent = shown({ mark: 'to_distribute', targets: [LOCAL] });

    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    await user.selectOptions(screen.getByRole('combobox', { name: 'New type' }), LOCAL.value);
    await user.click(screen.getByRole('button', { name: 'Give the event this type' }));
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect(
      screen.getByRole('heading', { level: 3, name: 'Fits none of the new types' }),
    ).toBeInTheDocument();
    await eraseForGood(user);

    await waitFor(() => {
      expect(sent.map(({ choice, type }) => ({ choice, type }))).toStrictEqual([
        { choice: 'distributed', type: LOCAL.value },
        { choice: 'fits_none', type: null },
      ]);
    });
    await expect(violations()).resolves.toStrictEqual([]);
  });
});
