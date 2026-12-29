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
const CHANGED_ELSEWHERE =
  'This changed on another device or in a scheduled task. Your input is kept below: compare it with the current version, then save again.';
const SETTLED = 'This event is settled: it needs no choice any more.';
const MOVED =
  'This event now waits for another choice: open the list of the type it now has to make it.';
const NO_OTHER_TYPE =
  'No other validated research type can take this event: it conforms, or it is erased.';
const DESCRIPTION = 'Every outlet writes about his trade request.';

/** The event of the row: to requalify unless `mark` says otherwise. */
const eventOf = (mark: ShownEvent['mark'] = 'to_requalify'): ShownEvent => ({
  eventId: EVENT_ID,
  playerName: 'Ilario Venkman',
  href: '/events/7',
  mark,
  typeId: TYPE_ID,
  typeName: 'Media storm',
  listHref: '/types/media-storm/review-events',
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
  const row = (event: ShownEvent, targets: readonly SelectOption[]) => (
    <ReviewRow
      action={action}
      typeId={TYPE_ID}
      event={event}
      targets={targets}
      isFirst={options.isFirst ?? true}
    />
  );
  const { rerender } = render(row(eventOf(options.mark), options.targets ?? [FEUD]));
  /** Shows the row as the list, read again, gives it. */
  const readAgain = (event: ShownEvent, targets: readonly SelectOption[] = [FEUD]): void => {
    rerender(row(event, targets));
  };
  return { sent, readAgain };
}

/** Sends the choice "conforms" of an event to requalify. */
async function saveConforms(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByRole('radio', { name: 'Conforms to the new version' }));
  await user.click(screen.getByRole('button', { name: 'Save the choice' }));
}

/** What the notice of an event changed elsewhere writes: its facts, terms and values. */
async function noticeFacts(): Promise<readonly (readonly [string, string])[]> {
  const notice = await screen.findByRole('alert');
  const details = within(notice).getAllByRole('definition');
  return within(notice)
    .getAllByRole('term')
    .map((term, index) => [term.textContent, details[index]?.textContent ?? ''] as const);
}

/** The texts of `texts` that the page shows. */
const shownAmong = (texts: readonly string[]): string[] =>
  texts.filter((text) => screen.queryByText(text) !== null);

/** Where the row says that its event stands: its mark, what the notice says, and its choices. */
function standing() {
  return {
    marks: shownAmong(['To requalify', 'To distribute']),
    says: shownAmong([CHANGED_ELSEWHERE, SETTLED, MOVED]),
    choices: ['Save the choice', 'Give the event this type', 'Erase the event'].filter(
      (name) => screen.queryByRole('button', { name }) !== null,
    ),
  };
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
    'The event is erased for good, with its case unless another event shares it, and the erasure is counted on the type sheet of this version.',
  );
  await user.click(within(first).getByRole('button', { name: 'Continue erasing' }));
  const second = await screen.findByRole('alertdialog', { name: 'Erase this event for good?' });
  await user.click(within(second).getByRole('button', { name: 'Erase the event for good' }));
}

/** The answer to a choice refused because the event changed meanwhile, showing it as `current`. */
const changedTo = (current: Partial<CurrentEvent>): ReviewState => ({
  status: 'changed_elsewhere',
  message: CHANGED_ELSEWHERE,
  current: {
    version: VERSION + 2,
    mark: 'to_requalify',
    typeId: TYPE_ID,
    typeName: 'Media storm',
    listHref: '/types/media-storm/review-events',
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
    const { sent } = shown({});

    expect(screen.queryByText(NO_OTHER_TYPE)).not.toBeInTheDocument();

    expect(screen.getAllByRole('radio').map((radio) => radio.getAttribute('value'))).toStrictEqual([
      'conforms',
      'reassigned',
    ]);
    await saveConforms(user);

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
    const { sent } = shown({}, { status: 'failed', message, fieldErrors: { target: [message] } });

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

  it('[TAX-25] says a refusal that a field explains once in the summary, linked to that field', async () => {
    const user = userEvent.setup();
    const message = 'Choose the type that the event goes to.';
    shown({}, { status: 'failed', message, fieldErrors: { target: [message] } });

    await user.click(screen.getByRole('button', { name: 'Save the choice' }));

    const summary = await screen.findByRole('alert');
    expect(within(summary).getAllByText(message)).toStrictEqual([
      within(summary).getByRole('link', { name: message }),
    ]);
  });

  it('[TAX-25] offers no reassignment without another validated research type, and says why', () => {
    shown({ targets: [] });

    expect(screen.getAllByRole('radio').map((radio) => radio.getAttribute('value'))).toStrictEqual([
      'conforms',
    ]);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getByText(NO_OTHER_TYPE)).toBeInTheDocument();
  });

  it('[TAX-25] shows the failure of a choice that keeps the event on its own form alone', async () => {
    const user = userEvent.setup();
    shown({}, { status: 'failed', message: UNAVAILABLE, fieldErrors: {} });

    await saveConforms(user);

    await expect(screen.findAllByText(UNAVAILABLE)).resolves.toHaveLength(1);
    expect(standing().choices).toStrictEqual(['Save the choice', 'Erase the event']);
  });

  it('[TAX-25] [CL-TAX-09] erases an event that does not conform after two questions, and shows a failure on its own form', async () => {
    const user = userEvent.setup();
    const { sent } = shown({}, { status: 'failed', message: UNAVAILABLE, fieldErrors: {} });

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
    const { sent } = shown({});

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

  it('[IHM-57] [IHM-58] offline, the distribution of an event is unavailable and says why, and nothing is sent', async () => {
    const user = userEvent.setup();
    const { sent } = shown({ mark: 'to_distribute', targets: [LOCAL] });
    await user.selectOptions(screen.getByRole('combobox', { name: 'New type' }), LOCAL.value);

    connection(false);
    const give = screen.getByRole('button', { name: 'Give the event this type' });

    expect(give).toBeDisabled();
    expect(give).toHaveAccessibleDescription(OFFLINE_REASON);
    await user.click(give);
    expect(sent).toStrictEqual([]);
    connection(true);
  });

  it('[CL-IHM-18] shows the event as it now stands after a choice refused as stale, and settles that version next, a failure between them included', async () => {
    const user = userEvent.setup();
    const { sent } = shown({}, changedTo({}), {
      status: 'failed',
      message: UNAVAILABLE,
      fieldErrors: {},
    });

    await saveConforms(user);

    await expect(noticeFacts()).resolves.toStrictEqual([
      ['Type', 'Media storm'],
      ['Reference date', 'Wed 20 Nov 2024'],
      ['Sheet version', '1'],
      ['Description', 'Every outlet writes about his trade request and his agent.'],
    ]);
    expect(standing()).toStrictEqual({
      marks: ['To requalify'],
      says: [CHANGED_ELSEWHERE],
      choices: ['Save the choice', 'Erase the event'],
    });
    await expect(violations()).resolves.toStrictEqual([]);
    await user.click(screen.getByRole('button', { name: 'Save the choice' }));
    await expect(screen.findByText(UNAVAILABLE)).resolves.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save the choice' }));

    await waitFor(() => {
      expect(sent.map(({ target }) => target.expectedVersion)).toStrictEqual([
        VERSION,
        VERSION + 2,
        VERSION + 2,
      ]);
    });
  });

  it('[CL-IHM-18] [IHM-61] says that an event settled on another device is settled, with its new type, and shows no mark and no choice', async () => {
    const user = userEvent.setup();
    shown(
      {},
      changedTo({
        mark: null,
        typeId: FEUD.value,
        typeName: FEUD.label,
        listHref: '/types/locker-room-feud/review-events',
        description: DESCRIPTION,
      }),
    );

    await saveConforms(user);

    await expect(noticeFacts()).resolves.toStrictEqual([
      ['Type', 'Locker room feud'],
      ['Reference date', 'Wed 20 Nov 2024'],
      ['Sheet version', '1'],
      ['Description', DESCRIPTION],
    ]);
    expect(standing()).toStrictEqual({
      marks: [],
      says: [CHANGED_ELSEWHERE, SETTLED],
      choices: [],
    });
    await expect(violations()).resolves.toStrictEqual([]);
  });

  it.each([
    [
      'the other mark',
      { mark: 'to_distribute', listHref: '/types/media-storm/review-events' },
      ['To distribute'],
    ],
    [
      'the same mark under another type',
      {
        typeId: FEUD.value,
        typeName: FEUD.label,
        listHref: '/types/locker-room-feud/review-events',
      },
      ['To requalify'],
    ],
  ] as const)(
    '[CL-IHM-18] [IHM-61] says that an event which now has %s waits for another choice, leads to its list and offers none here',
    async (_case, current, marks) => {
      const user = userEvent.setup();
      shown({}, changedTo(current));

      await saveConforms(user);

      await expect(screen.findByText(MOVED)).resolves.toBeInTheDocument();
      expect(
        screen.getByRole('link', { name: 'Open its list of events to review' }),
      ).toHaveAttribute('href', current.listHref);
      expect(standing()).toStrictEqual({ marks, says: [CHANGED_ELSEWHERE, MOVED], choices: [] });
      await expect(violations()).resolves.toStrictEqual([]);
    },
  );

  it('[CL-IHM-18] offers the choices of the new mark once the list, read again, holds the version of the notice', async () => {
    const user = userEvent.setup();
    const { sent, readAgain } = shown({}, changedTo({ mark: 'to_distribute' }));
    await saveConforms(user);
    await screen.findByText(MOVED);

    readAgain({ ...eventOf('to_distribute'), version: VERSION + 2 }, [LOCAL]);

    expect(standing()).toStrictEqual({
      marks: ['To distribute'],
      says: [],
      choices: ['Give the event this type', 'Erase the event'],
    });
    await user.selectOptions(screen.getByRole('combobox', { name: 'New type' }), LOCAL.value);
    await user.click(screen.getByRole('button', { name: 'Give the event this type' }));
    await waitFor(() => {
      expect(sent.map(({ target }) => target.expectedVersion)).toStrictEqual([
        VERSION,
        VERSION + 2,
      ]);
    });
  });

  it('[CL-IHM-18] settles the newer version of a list read again since the last answer', async () => {
    const user = userEvent.setup();
    const { sent, readAgain } = shown({}, changedTo({}));
    await saveConforms(user);
    await screen.findByText(CHANGED_ELSEWHERE);

    readAgain({ ...eventOf(), version: VERSION + 3 });
    await user.click(screen.getByRole('button', { name: 'Save the choice' }));

    await waitFor(() => {
      expect(sent.map(({ target }) => target.expectedVersion)).toStrictEqual([
        VERSION,
        VERSION + 3,
      ]);
    });
  });

  it('[TAX-29] makes the distribution unavailable without a validated type of the split, says how to get one back, and still erases', () => {
    shown({ mark: 'to_distribute', targets: [] });

    const give = screen.getByRole('button', { name: 'Give the event this type' });
    expect(give).toBeDisabled();
    expect(give).toHaveAccessibleDescription(
      'None of the types that this type was split into is validated any more: reactivate one of them from its type sheet to give it the event.',
    );
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Erase the event' })).toBeEnabled();
  });

  it('[TAX-29] [CL-TAX-22] gives an event of a split type one of the new types, or erases it when it fits none', async () => {
    const user = userEvent.setup();
    const { sent } = shown({ mark: 'to_distribute', targets: [LOCAL] });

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
