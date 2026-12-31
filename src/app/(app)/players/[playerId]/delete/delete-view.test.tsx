import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { Activity } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { toEpochMs } from '@/lib/time';
import { assertNoBettingWords, definition } from '@/lib/wording';

import { DeleteView, PlayerDeletion, PlayerNotWithdrawn } from './delete-view';

import type { PlayerDeletionProps } from './delete-view';
import type { PlayerDeletionState } from './schema';
import type { ReactNode } from 'react';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const PLAYER = 'Corwin Tallis';
const ADDRESSES = {
  player: '/players/6b1f0c52-7d0e-4a53-9c1e-2f7a8b9c0d1e',
  players: '/players',
} as const;
const BUTTON = 'Delete player data';
const FIRST_QUESTION = "Delete this player's data?";
const SECOND_QUESTION = 'Delete his data for good?';
const DONE = "The player's data were deleted.";
const GONE = 'This item no longer exists';
const LIST_LINK = 'Go to the player list';
const PLAYER_LINK = "Go to the player's page";
const UNAVAILABLE =
  "The app cannot delete this player's data right now: try again in a few minutes.";
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const CHANGED =
  'This changed on another device or in a scheduled task. Your input is kept below: compare it with the current version, then save again.';
const NOT_WITHDRAWN = {
  active:
    "This player's status is Active. Withdraw him first: only the data of a withdrawn player can be deleted.",
  paused:
    "This player's status is Paused. Withdraw him first: only the data of a withdrawn player can be deleted.",
} as const;
const VERSION = 7;
const DELETION: PlayerDeletionProps = {
  name: PLAYER,
  version: VERSION,
  counts: { events: 2, cases: 1, requests: 0 },
  horizon: '56 days',
  lines: [],
};
const DELETED: PlayerDeletionState = {
  status: 'deleted',
  outcome: { deletedCount: 0, refused: [], unreachable: [] },
  zone: 'Europe/Paris',
};
// One message deleted, one left: sent on Wednesday 18 November 2026 at 00:30 UTC.
const WITH_MESSAGES: PlayerDeletionState = {
  ...DELETED,
  outcome: {
    deletedCount: 1,
    refused: [],
    unreachable: [{ sentAt: toEpochMs(Date.UTC(2026, 10, 18, 0, 30)), isDigest: false }],
  },
};
const DELETED_COUNT = '1 Telegram message deleted.';
const FAILED: PlayerDeletionState = { status: 'failed', message: UNAVAILABLE, fieldErrors: {} };
const STALE: PlayerDeletionState = {
  status: 'changed_elsewhere',
  message: CHANGED,
  current: { displayName: 'Corwin Tallis Jr.', status: 'withdrawn', rowVersion: 9 },
};

type User = ReturnType<typeof userEvent.setup>;

/** The screen of `DELETION`, its action answering each attempt with the next of `answers`. */
function shown(...answers: readonly PlayerDeletionState[]) {
  const action = vi.fn<(expectedVersion: number) => Promise<PlayerDeletionState>>();
  for (const state of answers) {
    action.mockResolvedValueOnce(state);
  }
  const at = (block: ReactNode, mode: 'visible' | 'hidden' = 'visible') => (
    <Activity mode={mode}>
      <DeleteView action={action} addresses={ADDRESSES}>
        {block}
      </DeleteView>
    </Activity>
  );
  const view = render(at(<PlayerDeletion {...DELETION} />));
  return {
    ...view,
    action,
    /** The route read again, whose block is then `block`. */
    refreshedWith: (block: ReactNode) => {
      view.rerender(at(block));
    },
    /** The screen left, which Next.js keeps hidden, then opened again by Back. */
    leftAndReopened: () => {
      view.rerender(at(<PlayerDeletion {...DELETION} />, 'hidden'));
      view.rerender(at(<PlayerDeletion {...DELETION} />));
    },
  };
}

/** The block of a deleted player, as a route read again after the deletion gives it. */
function GoneBlock(): never {
  throw new Error('The block of a deleted player was rendered.');
}

/** The facts of "What disappears": the label of each term with its text. */
function disappearing(): readonly (readonly [string | null, string | null])[] {
  const details = screen.getAllByRole('definition');
  return screen
    .getAllByRole('term')
    .map((term, index) => [
      within(term).queryByRole('button')?.textContent ?? term.textContent,
      details[index]?.textContent ?? null,
    ]);
}

/** The button that asks the questions, read again each time: it is another element once its reason shows. */
const trigger = () => screen.getByRole('button', { name: BUTTON });

/** Presses the button `name` of the question `question`. */
async function answer(user: User, question: string, name: string): Promise<void> {
  const dialog = await screen.findByRole('alertdialog', { name: question });
  await user.click(within(dialog).getByRole('button', { name }));
}

/** Agrees to the first question, and waits for the second one. */
async function agreeOnce(user: User): Promise<HTMLElement> {
  await user.click(trigger());
  await answer(user, FIRST_QUESTION, 'Continue the deletion');
  return screen.findByRole('alertdialog', { name: SECOND_QUESTION });
}

/** Agrees to both questions. */
async function deleteData(user: User): Promise<void> {
  await agreeOnce(user);
  await answer(user, SECOND_QUESTION, 'Delete the data for good');
}

/** Waits for the focus on what replaced the block, `text`, then for the link that Tab reaches. */
async function expectFocusThenLink(user: User, text: string, link: string): Promise<void> {
  const target = await screen.findByText(
    (_, element) =>
      element?.getAttribute('tabindex') === '-1' && element.textContent.startsWith(text),
  );
  await waitFor(() => {
    expect(target).toHaveFocus();
  });
  await user.tab();
  expect(screen.getByRole('link', { name: link })).toHaveFocus();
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

describe('what the owner reads before a deletion', () => {
  it('[JOU-24] says what a deletion is, then lists the player and how many events, cases and requests disappear, before any question', () => {
    const { container } = shown();

    expect(
      screen.getByText(
        "Deleting a player's data erases his identity, his backtest requests with their coverage and imports, and every one of his events with its case.",
      ),
    ).toBeVisible();
    expect(screen.getByRole('heading', { level: 2, name: 'What disappears' })).toBeVisible();
    expect(disappearing()).toStrictEqual([
      ['Name', PLAYER],
      ['Event', '2 events'],
      ['Case', '1 case'],
      ['Backtest request', '0 requests'],
    ]);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    assertNoBettingWords(container.textContent);
  });

  it.each([
    { counts: { events: 1, cases: 0, requests: 2 }, written: ['1 event', '0 cases', '2 requests'] },
    { counts: { events: 0, cases: 2, requests: 1 }, written: ['0 events', '2 cases', '1 request'] },
  ])('[JOU-24] writes each noun in the form of its own number: $written', ({ counts, written }) => {
    shown().refreshedWith(<PlayerDeletion {...DELETION} counts={counts} />);

    expect(
      disappearing()
        .slice(1)
        .map(([, count]) => count),
    ).toStrictEqual(written);
  });

  it('[JOU-24] [CL-JOU-06] shows the limits in their order: the backups with the horizon and the restore, the exports, and that nothing undoes it', () => {
    shown();

    expect(screen.getByRole('heading', { level: 2, name: 'Limits of the deletion' })).toBeVisible();
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toStrictEqual([
      'Backups keep his data until they rotate out, at most 56 days. A restore made before then deletes him again, except a restore into a new database without the old one.',
      'Exports you already downloaded keep his data; deleting them is up to you.',
      'The deletion cannot be undone. The count of withdrawn events, which names nobody, grows by the number of his events.',
    ]);
  });

  it('[JOU-24] [DSN-27] [DSN-28] [CL-DSN-19] shows in Lot 2 the sheets and the articles after the requests, as numbers, and the messages that mention the player first among the limits, and passes axe', async () => {
    const lines = [
      { kind: 'messages', sentCount: 1 },
      { kind: 'alertSheets', erasedCount: 2, keptCount: 0 },
      { kind: 'articles', erasedCount: 1, keptCount: 3 },
    ] as const;
    const { container, refreshedWith } = shown();
    refreshedWith(<PlayerDeletion {...DELETION} lines={lines} />);

    expect(disappearing().slice(3)).toStrictEqual([
      ['Backtest request', '0 requests'],
      ['Alert sheet', '2 sheets erased whole, with their entries in the alert history.'],
      ['Article', '1 article erased. 3 articles kept for another event.'],
    ]);
    const limits = screen.getAllByRole('listitem').map((item) => item.textContent);
    expect(limits).toHaveLength(4);
    expect(limits[0]).toBe(
      '1 message already sent mentions this player. Telegram may refuse to delete the older ones; they then stay in the chat for you to delete.',
    );
    expect(await violations(container)).toStrictEqual([]);
  });

  it('[IHM-15] [CL-IHM-26] gives each glossary term, at its first label, the button that opens its definition', () => {
    shown();

    for (const term of ['event', 'case', 'backtestRequest'] as const) {
      const { label, text } = definition(term);
      expect(screen.getByRole('button', { name: label })).toHaveAttribute(
        'popovertarget',
        screen.getByText(text).id,
      );
    }
  });
});

describe('the confirmation of a deletion', () => {
  it('[JOU-24] deletes nothing when either question is canceled', async () => {
    const user = userEvent.setup();
    const { action } = shown();

    await user.click(trigger());
    await answer(user, FIRST_QUESTION, 'Keep his data');
    await agreeOnce(user);
    await answer(user, SECOND_QUESTION, 'Keep his data');

    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(action).not.toHaveBeenCalled();
  });

  it('[JOU-24] [CL-IHM-18] deletes once, with the version shown, only when both questions are agreed to', async () => {
    const user = userEvent.setup();
    const { action } = shown(DELETED);

    await user.click(trigger());
    expect(
      await screen.findByRole('alertdialog', { name: FIRST_QUESTION }),
    ).toHaveAccessibleDescription(
      'Everything listed on this screen as disappearing is erased, and the general trends are calculated again without him.',
    );
    await answer(user, FIRST_QUESTION, 'Continue the deletion');
    expect(
      await screen.findByRole('alertdialog', { name: SECOND_QUESTION }),
    ).toHaveAccessibleDescription('Nothing can bring these data back.');
    expect(action).not.toHaveBeenCalled();
    await answer(user, SECOND_QUESTION, 'Delete the data for good');

    await screen.findByText(DONE);
    expect(action).toHaveBeenCalledExactlyOnceWith(VERSION);
  });

  it('[JOU-24] [IHM-58] is unavailable offline and says why; a connection lost during the questions closes them with nothing sent', async () => {
    const user = userEvent.setup();
    const { action } = shown();
    await agreeOnce(user);

    connection(false);

    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(trigger()).toBeDisabled();
    expect(trigger()).toHaveAccessibleDescription(OFFLINE_REASON);
    expect(action).not.toHaveBeenCalled();

    connection(true);
    expect(trigger()).toBeEnabled();
  });

  it('renders only inside the view that keeps its result', () => {
    vi.spyOn(console, 'error').mockReturnValue();

    expect(() => render(<PlayerDeletion {...DELETION} />)).toThrow(
      'PlayerDeletion renders only inside a DeleteView, which keeps its result.',
    );
  });
});

describe('an attempt that deleted nothing', () => {
  it('[JOU-24] says that the app cannot delete now, keeps the screen, and lets the owner try again', async () => {
    const user = userEvent.setup();
    const { action } = shown(FAILED, DELETED);

    await deleteData(user);
    const summary = await screen.findByRole('alert', { name: 'The data were not deleted' });
    expect(within(summary).getByText(UNAVAILABLE)).toBeVisible();
    expect(screen.getByText(PLAYER)).toBeVisible();

    await deleteData(user);
    expect(await screen.findByText(DONE)).toBeVisible();
    expect(action.mock.calls).toStrictEqual([[VERSION], [VERSION]]);
  });

  it('[CL-IHM-18] shows the player as they now stand after a stale submission, then sends the version shown', async () => {
    const user = userEvent.setup();
    const { action } = shown(STALE, DELETED);

    await deleteData(user);
    const notice = await screen.findByRole('alert');
    expect(within(notice).getByRole('heading', { name: 'Changed elsewhere' })).toBeVisible();
    expect(within(notice).getByText(CHANGED)).toBeVisible();
    expect(within(notice).getByRole('heading', { name: 'Current version' })).toBeVisible();
    expect(
      within(notice)
        .getAllByRole('definition')
        .map((details) => details.textContent),
    ).toStrictEqual(['Corwin Tallis Jr.', 'Withdrawn']);

    await deleteData(user);
    await screen.findByText(DONE);
    expect(action.mock.calls).toStrictEqual([[VERSION], [9]]);
  });

  it('[CL-IHM-19] [CL-IHM-08] says that a player gone meanwhile no longer exists, takes the focus, and leads to the player list', async () => {
    const user = userEvent.setup();
    const { container } = shown({ status: 'gone' });

    await deleteData(user);

    await expectFocusThenLink(user, GONE, LIST_LINK);
    expect(container).toHaveTextContent(/^This item no longer existsGo to the player list$/u);
    expect(screen.getByRole('link')).toHaveAttribute('href', ADDRESSES.players);
  });

  it.each(['active', 'paused'] as const)(
    '[CA-JOU-15] [JOU-24] [CL-IHM-08] refuses a player who is %s again, in place of the confirmation, and takes the focus',
    async (playerStatus) => {
      const user = userEvent.setup();
      shown({ status: 'not_withdrawn', playerStatus });

      await deleteData(user);

      await expectFocusThenLink(user, NOT_WITHDRAWN[playerStatus], PLAYER_LINK);
      expect(screen.getByRole('link')).toHaveAttribute('href', ADDRESSES.player);
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
    },
  );

  it('[CA-JOU-15] asks again once the owner has left to withdraw the player and come back', async () => {
    const user = userEvent.setup();
    const { action, leftAndReopened } = shown(
      { status: 'not_withdrawn', playerStatus: 'active' },
      DELETED,
    );
    await deleteData(user);
    await screen.findByText(NOT_WITHDRAWN.active);

    leftAndReopened();

    expect(screen.queryByText(NOT_WITHDRAWN.active)).not.toBeInTheDocument();
    await deleteData(user);
    expect(await screen.findByText(DONE)).toBeVisible();
    expect(action).toHaveBeenCalledTimes(2);
  });
});

describe('the refusal of a player who is not withdrawn', () => {
  it.each(['active', 'paused'] as const)(
    '[CA-JOU-15] [JOU-24] gives the status of a player who is %s, asks to withdraw them first, links to their page and offers no confirmation',
    async (playerStatus) => {
      const { container } = render(
        <PlayerNotWithdrawn playerStatus={playerStatus} playerPath={ADDRESSES.player} />,
      );

      expect(screen.getByText(NOT_WITHDRAWN[playerStatus])).toBeVisible();
      expect(screen.getByRole('link', { name: PLAYER_LINK })).toHaveAttribute(
        'href',
        ADDRESSES.player,
      );
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
      expect(await violations(container)).toStrictEqual([]);
    },
  );
});

describe('the result of a deletion', () => {
  it('[JOU-24] [CL-TEL-09] [CL-IHM-08] takes the place of the player and the focus, names nobody and leads to the player list alone', async () => {
    const user = userEvent.setup();
    const { container } = shown(DELETED);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();

    await deleteData(user);

    await expectFocusThenLink(user, DONE, LIST_LINK);
    expect(container).toHaveTextContent(/^The player's data were deleted\.Go to the player list$/u);
    expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toStrictEqual([
      ADDRESSES.players,
    ]);
  });

  it('[JOU-24] [TEL-38] [CL-TEL-09] shows what became of the Telegram messages above the link to the player list', async () => {
    const user = userEvent.setup();
    const { container } = shown(WITH_MESSAGES);

    await deleteData(user);

    expect(await screen.findByText(DELETED_COUNT)).toBeVisible();
    expect(screen.getByRole('listitem')).toHaveTextContent(
      /^Wednesday 18 November 2026, 01:30 Paris time$/u,
    );
    expect(container).toHaveTextContent(/Paris timeGo to the player list$/u);
    expect(await violations(container)).toStrictEqual([]);
  });

  it('[JOU-24] [CL-TEL-09] stays with its messages when the route is read again, whose block then finds the player gone, until the owner leaves the screen', async () => {
    const user = userEvent.setup();
    const { refreshedWith, leftAndReopened } = shown(WITH_MESSAGES);
    await deleteData(user);
    await screen.findByText(DONE);

    refreshedWith(<GoneBlock />);
    expect(screen.getByText(DONE)).toBeVisible();
    expect(screen.getByText(DELETED_COUNT)).toBeVisible();

    leftAndReopened();
    expect(screen.queryByText(DONE)).not.toBeInTheDocument();
    expect(screen.queryByText(DELETED_COUNT)).not.toBeInTheDocument();
  });

  it('[JOU-24] keeps the first result of a deletion confirmed again before it answered', async () => {
    const user = userEvent.setup();
    const { action } = shown();
    const first = Promise.withResolvers<PlayerDeletionState>();
    action.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ status: 'gone' });

    await deleteData(user);
    await deleteData(user);
    await act(async () => {
      first.resolve(DELETED);
      await first.promise;
    });

    expect(await screen.findByText(DONE)).toBeVisible();
    expect(action).toHaveBeenCalledOnce();
  });
});

describe('the deletion screen for assistive technology', () => {
  it('[IHM-60] [CL-IHM-08] passes the WCAG 2.2 AA rules before the questions, on both, and offline', async () => {
    const user = userEvent.setup();
    const { container } = shown();
    expect(await violations(container)).toStrictEqual([]);

    await user.click(trigger());
    await screen.findByRole('alertdialog', { name: FIRST_QUESTION });
    expect(await violations(document.body)).toStrictEqual([]);
    await answer(user, FIRST_QUESTION, 'Continue the deletion');
    await screen.findByRole('alertdialog', { name: SECOND_QUESTION });
    expect(await violations(document.body)).toStrictEqual([]);

    connection(false);
    await screen.findByText(OFFLINE_REASON);
    expect(await violations(container)).toStrictEqual([]);
  });

  it.each([
    { state: FAILED, text: UNAVAILABLE },
    { state: STALE, text: CHANGED },
    { state: { status: 'gone' } as const, text: GONE },
    {
      state: { status: 'not_withdrawn', playerStatus: 'paused' } as const,
      text: NOT_WITHDRAWN.paused,
    },
    { state: DELETED, text: DONE },
  ])('[IHM-60] [CL-IHM-08] passes them on the answer $state.status', async ({ state, text }) => {
    const user = userEvent.setup();
    const { container } = shown(state);

    await deleteData(user);
    await screen.findByText(text);

    expect(await violations(container)).toStrictEqual([]);
  });
});
