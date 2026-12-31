import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { Activity, StrictMode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { toEpochMs } from '@/lib/time';
import { assertNoBettingWords } from '@/lib/wording';

import { EventWithdrawal, WithdrawView } from './withdraw-view';

import type { WithdrawalState } from './schema';
import type { EventWithdrawalProps } from './withdraw-view';
import type { RenderOptions } from '@testing-library/react';
import type { ReactNode } from 'react';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const DESCRIPTION = 'Every outlet covered the player on the same day.';
const PLAYER = 'Corwin Tallis';
const BUTTON = 'Withdraw and erase';
const FIRST_QUESTION = 'Withdraw and erase this event?';
const SECOND_QUESTION = 'Erase this event for good?';
const GONE = 'This item no longer exists';
const DRAFT = 'The import draft in progress for Corwin Tallis will be discarded.';
const DRAFT_COPY =
  'A device keeps its copy of that draft until it next connects, and at most until the draft expires.';
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const CASE_PATH = '/cases/12';
const PLAYER_PATH = '/players/6b1f0c52-7d0e-4a53-9c1e-2f7a8b9c0d1e';
const HISTORICAL: EventWithdrawalProps = {
  event: { description: DESCRIPTION, origin: 'historical' },
  heldCase: { isRebuilt: false, path: CASE_PATH },
  importDraftOf: null,
  horizon: { length: '56 days', end: 'Fri 15 Jan 2027' },
  lines: [],
};
// A line of each Lot 2 area, as the preview of a withdrawal gives them.
const LOT2: EventWithdrawalProps = {
  ...HISTORICAL,
  lines: [
    { kind: 'messages', sentCount: 3 },
    { kind: 'alertSheets', erasedCount: 1, keptCount: 2 },
    { kind: 'articles', erasedCount: 4, keptCount: 1 },
  ],
};
const MESSAGES =
  '3 messages already sent mention this event. Telegram may refuse to delete the older ones; they then stay in the chat for you to delete.';
const CALENDAR: EventWithdrawalProps = {
  ...HISTORICAL,
  event: { description: 'Corwin Tallis plays on his birthday.', origin: 'calendar' },
};
const WITHDRAWN: WithdrawalState = {
  status: 'withdrawn',
  outcome: { deletedCount: 0, refused: [], unreachable: [] },
  zone: 'Europe/Paris',
  playerPath: PLAYER_PATH,
};
// One message deleted, one left: sent on Wednesday 18 November 2026 at 00:30 UTC.
const WITH_MESSAGES: WithdrawalState = {
  ...WITHDRAWN,
  outcome: {
    deletedCount: 1,
    refused: [{ sentAt: toEpochMs(Date.UTC(2026, 10, 18, 0, 30)), isDigest: true }],
    unreachable: [],
  },
};
const DELETED_COUNT = '1 Telegram message deleted.';
const LEFT_LINE = 'Wednesday 18 November 2026, 01:30 Paris time, a digest';
const RESULT_WITHOUT_MESSAGES = /^An event was withdrawn\.Go to the player's page$/u;
const REFUSED: WithdrawalState = { status: 'failed', message: GONE, fieldErrors: {} };
// What the limits of every event say, in the order of CL-DSN-19.
const BACKUPS =
  'Backups keep this event until they rotate out, at most 56 days. A restore made before then withdraws it again, except a restore into a new database without the old one.';
const EXPORTS = 'Exports you already downloaded keep it; deleting them is up to you.';
const DEVICES = 'A device left offline shows it until its next refresh.';
const RETURN =
  'Until Fri 15 Jan 2027, detection will not recreate it and a later import will flag it; after that, collection or a later backtest can bring it back, to decline or withdraw again.';
const CALENDAR_RETURN =
  'A later full derivation can bring it back once 56 days have passed; excluding its case is the permanent alternative.';

/** The screen of `props`, rendered with `options`, its action answering each attempt with the next of `answers`. */
function shownWith(
  options: RenderOptions,
  props: EventWithdrawalProps,
  ...answers: readonly WithdrawalState[]
) {
  const action = vi.fn<() => Promise<WithdrawalState>>();
  for (const answer of answers) {
    action.mockResolvedValueOnce(answer);
  }
  const at = (block: ReactNode, mode: 'visible' | 'hidden' = 'visible') => (
    <Activity mode={mode}>
      <WithdrawView action={action}>{block}</WithdrawView>
    </Activity>
  );
  const view = render(at(<EventWithdrawal {...props} />), options);
  return {
    ...view,
    action,
    /** The route read again, whose block is then `block`. */
    refreshedWith: (block: ReactNode) => {
      view.rerender(at(block));
    },
    /** The screen left, which Next.js keeps hidden, then opened again by Back. */
    leftAndReopened: () => {
      view.rerender(at(<EventWithdrawal {...props} />, 'hidden'));
      view.rerender(at(<EventWithdrawal {...props} />));
    },
  };
}

/** The same screen, rendered without options. */
function shown(props: EventWithdrawalProps, ...answers: readonly WithdrawalState[]) {
  return shownWith({}, props, ...answers);
}

/** The block of an event that is gone, as a route read again after its withdrawal gives it. */
function GoneBlock(): never {
  throw new Error('The block of a withdrawn event was rendered.');
}

/** The element that takes the focus once the event is withdrawn: the one around the result. */
function resultTarget(): HTMLElement | null {
  return screen.getByText('An event was withdrawn.').closest('[tabindex="-1"]');
}

/** The facts of "What disappears": each term with its text. */
function disappearing(): readonly (readonly [string | null, string | null])[] {
  const terms = screen.getAllByRole('term');
  const details = screen.getAllByRole('definition');
  return terms.map((term, index) => [
    // The label alone of a term whose definition opens with a tap.
    within(term).queryByRole('button')?.textContent ?? term.textContent,
    details[index]?.textContent ?? null,
  ]);
}

/** The limits, in their order. */
const limits = () => screen.getAllByRole('listitem').map((item) => item.textContent.trim());

/** The button that asks the questions, read again each time: it is another element once its reason shows. */
const trigger = () => screen.getByRole('button', { name: BUTTON });

/** Agrees to the first question, and gives the second one. */
async function agreeOnce(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await user.click(trigger());
  const first = await screen.findByRole('alertdialog', { name: FIRST_QUESTION });
  await user.click(within(first).getByRole('button', { name: 'Continue the withdrawal' }));
  return screen.findByRole('alertdialog', { name: SECOND_QUESTION });
}

/** Agrees to both questions. */
async function withdraw(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  const second = await agreeOnce(user);
  await user.click(within(second).getByRole('button', { name: 'Erase the event for good' }));
}

/** The device losing or finding its connection, as the browser says it. */
function connection(isOnline: boolean): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(isOnline);
  act(() => {
    globalThis.dispatchEvent(new Event(isOnline ? 'online' : 'offline'));
  });
}

/** The WCAG 2.2 AA violations of `element`. */
async function violations(element: Element): Promise<readonly unknown[]> {
  const results = await axe.run(element, WCAG_22_AA);
  return results.violations;
}

describe('what the owner reads before a withdrawal', () => {
  it('[DSN-26] [DSN-28] [IHM-68] says that a withdrawal is a permanent erasure, neither a dismissal nor a deletion, for a sensitivity reason and never for the game that followed', () => {
    const { container } = shown(HISTORICAL);

    expect(
      screen.getByText(
        'A withdrawal erases the event for good. It is neither a dismissal, which keeps the event, nor a deletion, which corrects an error.',
      ),
    ).toBeVisible();
    expect(
      screen.getByText(
        'A withdrawal answers a sensitivity reason and never depends on the game that followed.',
      ),
    ).toBeVisible();
    assertNoBettingWords(container.textContent);
  });

  it('[DSN-27] [DSN-28] [IHM-68] lists what disappears with a historical event, down to its mentions in the import trace', () => {
    shown(HISTORICAL);

    expect(screen.getByRole('heading', { level: 2, name: 'What disappears' })).toBeVisible();
    expect(disappearing()).toStrictEqual([
      ['Event', DESCRIPTION],
      ['Sources', 'Every source recorded for the event, with its link.'],
      ['Context', 'Every indication recorded about a return from injury or the game stakes.'],
      ['Case', 'Erased with the event: it holds no other.'],
      ['Correction history', 'Every correction made to the event.'],
      ['Import history', 'Every mention of the event, counts included.'],
    ]);
  });

  it('[DSN-28] [CL-DSN-20] names no source, no import and no correction but those of its context for a calendar-derived event', () => {
    shown(CALENDAR);

    expect(disappearing()).toStrictEqual([
      ['Event', 'Corwin Tallis plays on his birthday.'],
      ['Context', 'Every indication recorded about a return from injury or the game stakes.'],
      ['Case', 'Erased with the event: it holds no other.'],
      ['Correction history', 'Every correction made to its context.'],
    ]);
  });

  it('[DSN-28] [CL-SUI-17] says that a case which holds other events is rebuilt from them, as if the event had never been recorded', () => {
    shown({ ...HISTORICAL, heldCase: { isRebuilt: true, path: CASE_PATH } });

    expect(disappearing()).toContainEqual([
      'Case',
      'Rebuilt from its other events, as if this one had never been recorded: only its part in the case goes.',
    ]);
  });

  it('[DSN-28] says nothing of a case for an event in none, nor of an import for a detected event', () => {
    shown({ ...HISTORICAL, event: { ...HISTORICAL.event, origin: 'detected' }, heldCase: null });

    expect(disappearing().map(([term]) => term)).toStrictEqual([
      'Event',
      'Sources',
      'Context',
      'Correction history',
    ]);
  });

  it('[DSN-27] [DSN-28] [CL-DSN-23] adds in Lot 2 the alert sheets and the articles, erased and kept, as numbers after the case', () => {
    shown(LOT2);

    expect(disappearing()).toStrictEqual([
      ['Event', DESCRIPTION],
      ['Sources', 'Every source recorded for the event, with its link.'],
      ['Context', 'Every indication recorded about a return from injury or the game stakes.'],
      ['Case', 'Erased with the event: it holds no other.'],
      [
        'Alert sheet',
        '1 sheet erased whole, with its entry in the alert history. 2 sheets kept for another event, without the parts about what is erased.',
      ],
      ['Article', '4 articles erased. 1 article kept for another event.'],
      ['Correction history', 'Every correction made to the event.'],
      ['Import history', 'Every mention of the event, counts included.'],
    ]);
  });

  it('[CA-DSN-11] [CL-DSN-19] [CL-TEL-09] recalls that the game that followed never counts, then lists the messages already sent first, the backups, the exports, the offline devices and the return, and passes axe', async () => {
    const { container } = shown(LOT2);

    expect(
      screen.getByText(
        'A withdrawal answers a sensitivity reason and never depends on the game that followed.',
      ),
    ).toBeVisible();
    expect(limits()).toStrictEqual([MESSAGES, BACKUPS, EXPORTS, DEVICES, RETURN]);
    expect(await violations(container)).toStrictEqual([]);
  });

  it('[CL-DSN-19] states no limit of messages when none was sent', () => {
    shown({ ...HISTORICAL, lines: [{ kind: 'messages', sentCount: 0 }] });

    expect(limits()).toStrictEqual([BACKUPS, EXPORTS, DEVICES, RETURN]);
  });

  it('[IHM-15] [CL-IHM-26] opens the definition of a glossary term from its first label', () => {
    shown(HISTORICAL);

    expect(screen.getByRole('button', { name: 'Event' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Case' })).toBeVisible();
  });

  it('[DSN-28] [CL-DSN-07] [CL-DSN-19] shows the Lot 1 limits in their order, the horizon in days and its end', () => {
    shown(HISTORICAL);

    expect(
      screen.getByRole('heading', { level: 2, name: 'Limits of the withdrawal' }),
    ).toBeVisible();
    expect(limits()).toStrictEqual([BACKUPS, EXPORTS, DEVICES, RETURN]);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('[DSN-28] [CL-DSN-09] [CL-DSN-19] adds for a calendar-derived event that a full derivation can bring it back, with a link to its case, whose exclusion is the alternative', () => {
    shown(CALENDAR);

    expect(limits()).toStrictEqual([
      BACKUPS,
      EXPORTS,
      DEVICES,
      RETURN,
      `${CALENDAR_RETURN} Open the case`,
    ]);
    expect(screen.getByRole('link', { name: 'Open the case' })).toHaveAttribute('href', CASE_PATH);
  });

  it('[CL-DSN-09] links to no case for a calendar-derived event in none', () => {
    shown({ ...CALENDAR, heldCase: null });

    expect(limits().at(-1)).toBe(CALENDAR_RETURN);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('[DSN-28] [CL-DSN-22] says that the import draft of the player will be discarded, in the confirmation too, and how long a device keeps its copy', async () => {
    const user = userEvent.setup();
    shown({ ...HISTORICAL, importDraftOf: PLAYER });

    expect(limits()).toStrictEqual([BACKUPS, EXPORTS, DEVICES, `${DRAFT} ${DRAFT_COPY}`, RETURN]);

    await user.click(trigger());
    const question = await screen.findByRole('alertdialog', { name: FIRST_QUESTION });
    expect(within(question).getByText(DRAFT)).toBeVisible();
  });
});

describe('the confirmation of a withdrawal', () => {
  it('[DSN-28] [IHM-68] withdraws once, only when both questions are agreed to, and speaks of no draft without one', async () => {
    const user = userEvent.setup();
    const { action } = shown(HISTORICAL, WITHDRAWN);

    await user.click(trigger());
    const first = await screen.findByRole('alertdialog', { name: FIRST_QUESTION });
    expect(first).toHaveAccessibleDescription(
      'Everything listed on this screen as disappearing is erased, and the profiles are calculated again without the event.',
    );
    expect(within(first).queryByText(/import draft/u)).not.toBeInTheDocument();
    await user.click(within(first).getByRole('button', { name: 'Keep the event' }));

    const second = await agreeOnce(user);
    expect(second).toHaveAccessibleDescription(
      'A withdrawal cannot be undone. Only the count of withdrawn events, which names nothing, grows by one.',
    );
    expect(action).not.toHaveBeenCalled();
    await user.click(within(second).getByRole('button', { name: 'Erase the event for good' }));

    await screen.findByText('An event was withdrawn.');
    expect(action).toHaveBeenCalledOnce();
  });

  it('[IHM-57] [IHM-58] is unavailable offline and says why, and available again online', () => {
    shown(HISTORICAL);
    expect(trigger()).toBeEnabled();

    connection(false);
    expect(trigger()).toBeDisabled();
    expect(trigger()).toHaveAccessibleDescription(OFFLINE_REASON);

    connection(true);
    expect(trigger()).toBeEnabled();
  });

  it('[CL-DSN-05] tells why nothing was withdrawn, and keeps the screen', async () => {
    const user = userEvent.setup();
    shown(HISTORICAL, REFUSED);

    await withdraw(user);

    const summary = await screen.findByRole('alert', { name: 'The event was not withdrawn' });
    expect(within(summary).getByText(GONE)).toBeVisible();
    expect(screen.getByText(DESCRIPTION)).toBeVisible();
    expect(screen.queryByText('An event was withdrawn.')).not.toBeInTheDocument();
  });

  it('renders only inside the view that keeps its result', () => {
    vi.spyOn(console, 'error').mockReturnValue();

    expect(() => render(<EventWithdrawal {...HISTORICAL} />)).toThrow(
      'EventWithdrawal renders only inside a WithdrawView, which keeps its result.',
    );
  });
});

describe('the result of a withdrawal', () => {
  it('[IHM-68] [DSN-29] takes the place of the event, names nothing and leads to the player’s page', async () => {
    const user = userEvent.setup();
    const { container } = shown({ ...HISTORICAL, importDraftOf: PLAYER }, WITHDRAWN);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();

    await withdraw(user);

    expect(await screen.findByText('An event was withdrawn.')).toBeVisible();
    expect(container).toHaveTextContent(RESULT_WITHOUT_MESSAGES);
    expect(screen.getByRole('link', { name: "Go to the player's page" })).toHaveAttribute(
      'href',
      PLAYER_PATH,
    );
  });

  it('[CL-IHM-08] takes the focus, which the button that left with the event held, so that the keyboard goes on to the player’s page (WCAG 2.4.3)', async () => {
    const user = userEvent.setup();
    shown(HISTORICAL, WITHDRAWN);
    expect(document.body).toHaveFocus();

    await withdraw(user);

    await screen.findByText('An event was withdrawn.');
    await waitFor(() => {
      expect(resultTarget()).toHaveFocus();
    });
    await user.tab();
    expect(screen.getByRole('link', { name: "Go to the player's page" })).toHaveFocus();
  });

  it('[IHM-68] [CL-TEL-09] stays when the route is read again, whose block then finds the event gone', async () => {
    const user = userEvent.setup();
    const { refreshedWith } = shown(HISTORICAL, WITHDRAWN);
    await withdraw(user);
    await screen.findByText('An event was withdrawn.');

    refreshedWith(<GoneBlock />);

    expect(screen.getByText('An event was withdrawn.')).toBeVisible();
  });

  it('[IHM-68] [TEL-38] [CL-TEL-09] [CL-IHM-08] shows what became of the Telegram messages above the link, and still takes the focus', async () => {
    const user = userEvent.setup();
    const { container } = shown(HISTORICAL, WITH_MESSAGES);

    await withdraw(user);

    expect(await screen.findByText(DELETED_COUNT)).toBeVisible();
    expect(screen.getByRole('listitem')).toHaveTextContent(LEFT_LINE);
    expect(container).toHaveTextContent(/a digestGo to the player's page$/u);
    await waitFor(() => {
      expect(resultTarget()).toHaveFocus();
    });
    expect(await violations(container)).toStrictEqual([]);
  });

  it('[IHM-68] [CL-TEL-09] keeps the messages when the route is read again, until the owner leaves the screen, and only the notice and the link on the way back', async () => {
    const user = userEvent.setup();
    const { container, refreshedWith, leftAndReopened } = shown(HISTORICAL, WITH_MESSAGES);
    await withdraw(user);
    await screen.findByText(DELETED_COUNT);

    refreshedWith(<GoneBlock />);
    expect(screen.getByText(DELETED_COUNT)).toBeVisible();
    expect(screen.getByRole('listitem')).toHaveTextContent(LEFT_LINE);

    leftAndReopened();
    expect(container).toHaveTextContent(RESULT_WITHOUT_MESSAGES);
    expect(screen.getByRole('link', { name: "Go to the player's page" })).toBeVisible();
  });

  it('[IHM-68] [CL-TEL-09] shows them to an owner who had left the screen and come back before the withdrawal', async () => {
    const user = userEvent.setup();
    const { leftAndReopened } = shownWith({ wrapper: StrictMode }, HISTORICAL, WITH_MESSAGES);

    leftAndReopened();
    await withdraw(user);

    expect(await screen.findByText(DELETED_COUNT)).toBeVisible();
    expect(screen.getByRole('listitem')).toHaveTextContent(LEFT_LINE);
  });

  it('[IHM-68] keeps the first result of a withdrawal confirmed again before it answered', async () => {
    const user = userEvent.setup();
    const { action } = shown(HISTORICAL);
    const first = Promise.withResolvers<WithdrawalState>();
    action.mockReturnValueOnce(first.promise).mockResolvedValueOnce(REFUSED);

    await withdraw(user);
    await withdraw(user);
    await act(async () => {
      first.resolve(WITHDRAWN);
      await first.promise;
    });

    expect(await screen.findByText('An event was withdrawn.')).toBeVisible();
    expect(action).toHaveBeenCalledOnce();
  });
});

describe('the withdrawal screen for assistive technology', () => {
  it('[IHM-60] [CL-IHM-08] passes the WCAG 2.2 AA rules before, during and after the confirmation', async () => {
    const user = userEvent.setup();
    const { container } = shown({ ...CALENDAR, importDraftOf: PLAYER }, REFUSED, WITHDRAWN);
    expect(await violations(container)).toStrictEqual([]);

    const second = await agreeOnce(user);
    expect(await violations(document.body)).toStrictEqual([]);
    await user.click(within(second).getByRole('button', { name: 'Erase the event for good' }));
    await screen.findByRole('alert');
    expect(await violations(container)).toStrictEqual([]);

    await withdraw(user);
    await screen.findByText('An event was withdrawn.');
    expect(await violations(container)).toStrictEqual([]);
  });
});
