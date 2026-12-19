import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { RequestActions } from './request-block-forms';

import type { EditState, RequestTarget } from './request-block-actions';
import type { EditAction } from './request-block-forms';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const REQUEST_ID = 12;
const VERSION = 3;
const TYPES = [
  { id: 'media-storm', name: 'Media storm' },
  { id: 'public-feud', name: 'Public feud' },
] as const;
const SEASONS = [{ value: '2024-25', label: '2024-25, ending Sun 22 Jun 2025' }] as const;
const IDLE: EditState = { status: 'idle' };
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const NOTHING_CHOSEN = 'Choose a type to take out or a season to end with first.';
const EARLIER_VERSION =
  'This prompt uses an earlier version of a type sheet. Update the request before copying it.';
const CURRENT: EditState = {
  status: 'changed_elsewhere',
  message: 'This changed on another device or in a scheduled task.',
  current: {
    version: 5,
    facts: [
      ['Status', 'To do'],
      ['Media storm', 'From Tue 24 Oct 2023 to Mon 2 Nov 2026'],
    ],
  },
};

/** The Reduce button, as the form now renders it: its state changes the element. */
const reduceButton = () => screen.getByRole('button', { name: 'Reduce' });

type Sent = Readonly<{ target: RequestTarget; fields: readonly (readonly [string, string])[] }>;

/** An action that answers each attempt with the next of `answers`, and what it received. */
function actionOf(answers: readonly EditState[]): Readonly<{ action: EditAction; sent: Sent[] }> {
  const sent: Sent[] = [];
  const action = vi.fn(async (target: RequestTarget, data: FormData) => {
    const fields = [...data].map(
      ([name, value]) => [name, typeof value === 'string' ? value : value.name] as const,
    );
    sent.push({ target, fields });
    await Promise.resolve();
    return answers[sent.length - 1] ?? IDLE;
  });
  return { action, sent };
}

type Answers = Readonly<{
  update?: readonly EditState[];
  reduce?: readonly EditState[];
  cancel?: readonly EditState[];
}>;

/** What the page gives the actions: the version of the request, its types and its seasons. */
type PageRender = Readonly<{
  version?: number;
  types?: readonly (typeof TYPES)[number][];
  seasons?: readonly (typeof SEASONS)[number][];
}>;

/**
 * The actions of a request to do, each answering with its `answers`, and `again`, which
 * renders them as the page renders them again, after a save, with its new props.
 */
function shown(
  answers: Answers = {},
  { isOutdated = false, ...page }: PageRender & { isOutdated?: boolean } = {},
) {
  const update = actionOf(answers.update ?? []);
  const reduce = actionOf(answers.reduce ?? []);
  const cancel = actionOf(answers.cancel ?? []);
  const actions = ({ version = VERSION, types = TYPES, seasons = SEASONS }: PageRender) => (
    <RequestActions
      requestId={REQUEST_ID}
      version={version}
      isOutdated={isOutdated}
      types={types}
      seasons={seasons}
      update={update.action}
      reduce={reduce.action}
      cancel={cancel.action}
    />
  );
  const view = render(actions(page));
  return {
    ...view,
    again: (props: PageRender) => {
      view.rerender(actions(props));
    },
    sent: { update: update.sent, reduce: reduce.sent, cancel: cancel.sent },
  };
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

const target = (expectedVersion = VERSION): RequestTarget => ({
  requestId: REQUEST_ID,
  expectedVersion,
});

describe('the actions of a request to do', () => {
  it('[IHM-27] [BKT-15] updates the version that the page showed, and says it was saved', async () => {
    const user = userEvent.setup();
    const { container, sent } = shown({
      update: [{ status: 'succeeded', message: 'Request updated.' }],
    });

    await user.click(screen.getByRole('button', { name: 'Update' }));

    expect(await screen.findByText('Request updated.')).toBeVisible();
    expect(sent.update).toStrictEqual([{ target: target(), fields: [] }]);
    expect(
      screen.getByText(
        'Adds the research types validated since its creation, ends every period today and produces the prompt again.',
      ),
    ).toBeVisible();
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[IHM-27] [TAX-23] calls for Update when a type sheet changed since the prompt, and only then', () => {
    const { unmount } = shown({}, { isOutdated: true });

    expect(screen.getByText(EARLIER_VERSION)).toBeVisible();

    unmount();
    shown();

    expect(screen.queryByText(EARLIER_VERSION)).not.toBeInTheDocument();
  });

  it('[IHM-27] [CL-BKT-09] offers Reduce only once a type or a season is chosen, and says why before', async () => {
    const user = userEvent.setup();
    const { container } = shown();
    const season = screen.getByRole('combobox', { name: 'End the periods with a season' });

    expect(reduceButton()).toBeDisabled();
    expect(reduceButton()).toHaveAccessibleDescription(NOTHING_CHOSEN);
    expect(
      within(season)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toStrictEqual(['Keep the current ends', '2024-25, ending Sun 22 Jun 2025']);
    await expect(violations(container)).resolves.toStrictEqual([]);

    await user.click(screen.getByRole('checkbox', { name: 'Public feud' }));

    expect(reduceButton()).toBeEnabled();
  });

  it('[IHM-27] [CL-BKT-09] withdraws Reduce once the choice is undone, a type or a season', async () => {
    const user = userEvent.setup();
    shown();
    const season = screen.getByRole('combobox', { name: 'End the periods with a season' });
    await user.click(screen.getByRole('checkbox', { name: 'Public feud' }));

    await user.click(screen.getByRole('checkbox', { name: 'Public feud' }));

    expect(reduceButton()).toBeDisabled();

    await user.selectOptions(season, '2024-25');

    expect(reduceButton()).toBeEnabled();

    await user.selectOptions(season, '');

    expect(reduceButton()).toBeDisabled();
  });

  it.each([
    { choice: 'a season', control: 'combobox', page: { seasons: [] } },
    { choice: 'a type', control: 'checkbox', page: { types: [TYPES[0]] } },
  ] as const)(
    '[IHM-27] [CL-BKT-09] withdraws Reduce once a reduction to $choice is saved and the page shows the request again',
    async ({ control, page }) => {
      const user = userEvent.setup();
      const { again } = shown({ reduce: [{ status: 'succeeded', message: 'Request reduced.' }] });
      await (control === 'combobox'
        ? user.selectOptions(screen.getByRole('combobox'), '2024-25')
        : user.click(screen.getByRole('checkbox', { name: 'Public feud' })));
      await user.click(reduceButton());
      expect(await screen.findByText('Request reduced.')).toBeVisible();

      again({ version: VERSION + 1, ...page });

      expect(reduceButton()).toBeDisabled();
      expect(reduceButton()).toHaveAccessibleDescription(NOTHING_CHOSEN);
      expect(screen.getByText('Request reduced.')).toBeVisible();
    },
  );

  it('[IHM-27] [CL-BKT-09] starts the choice afresh on a new version, a season still offered set back to the current ends', async () => {
    const user = userEvent.setup();
    const { again } = shown();
    await user.selectOptions(screen.getByRole('combobox'), '2024-25');
    await user.click(screen.getByRole('checkbox', { name: 'Media storm' }));

    again({ version: VERSION + 1 });

    expect(screen.getByRole('combobox')).toHaveValue('');
    expect(screen.getByRole('checkbox', { name: 'Media storm' })).not.toBeChecked();
    expect(reduceButton()).toBeDisabled();
  });

  it('[IHM-27] [BKT-15] sends the types taken out and the season chosen', async () => {
    const user = userEvent.setup();
    const { sent } = shown();

    await user.click(screen.getByRole('checkbox', { name: 'Public feud' }));
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'End the periods with a season' }),
      '2024-25',
    );
    await user.click(screen.getByRole('button', { name: 'Reduce' }));

    await waitFor(() => {
      expect(sent.reduce).toStrictEqual([
        {
          target: target(),
          fields: [
            ['remove:public-feud', 'on'],
            ['season', '2024-25'],
          ],
        },
      ]);
    });
  });

  it('[CL-BKT-09] offers no season when the request offers none', () => {
    shown({}, { seasons: [] });

    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getAllByRole('checkbox')).toHaveLength(TYPES.length);
  });

  it('[IHM-27] [CL-BKT-09] shows the refusal of a reduction that leaves no type, and keeps the owner choice', async () => {
    const user = userEvent.setup();
    const message =
      'This reduction would leave no type to research. Choose a later season or keep at least one type.';
    const { container } = shown({ reduce: [{ status: 'failed', message, fieldErrors: {} }] });

    await user.click(screen.getByRole('checkbox', { name: 'Media storm' }));
    await user.click(screen.getByRole('checkbox', { name: 'Public feud' }));
    await user.click(screen.getByRole('button', { name: 'Reduce' }));

    expect(await screen.findByText(message)).toBeVisible();
    expect(screen.getByRole('checkbox', { name: 'Media storm' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Public feud' })).toBeChecked();
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[CL-BKT-09] shows the refusal of a season beside its field', async () => {
    const user = userEvent.setup();
    const message = 'This season is no longer offered for this request.';
    shown({ reduce: [{ status: 'failed', message, fieldErrors: { season: [message] } }] });
    const season = screen.getByRole('combobox', { name: 'End the periods with a season' });

    await user.selectOptions(season, '2024-25');
    await user.click(screen.getByRole('button', { name: 'Reduce' }));

    await waitFor(() => {
      expect(season).toHaveAccessibleDescription(message);
    });
    expect(season).toHaveValue('2024-25');
  });

  it('[IHM-27] [BKT-14] asks a confirmation before canceling, and cancels nothing when the owner keeps the request', async () => {
    const user = userEvent.setup();
    const { sent } = shown();

    await user.click(screen.getByRole('button', { name: 'Cancel request' }));
    const question = await screen.findByRole('alertdialog', { name: 'Cancel this request?' });

    expect(question).toHaveAccessibleDescription(
      'The request stays in the history as canceled, and you can then create a new one for this player.',
    );
    await expect(violations(document.body)).resolves.toStrictEqual([]);

    await user.click(within(question).getByRole('button', { name: 'Keep the request' }));

    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(sent.cancel).toStrictEqual([]);
  });

  it('[IHM-27] [BKT-14] sends the optional reason and the version once the owner confirms', async () => {
    const user = userEvent.setup();
    const { sent } = shown();
    const reason = screen.getByRole('textbox', { name: 'Reason' });

    expect(reason).toHaveAccessibleDescription(
      'Optional. Say why in your own words, without quoting anyone.',
    );

    await user.type(reason, 'Done by hand');
    await user.click(screen.getByRole('button', { name: 'Cancel request' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel the request' }));

    await waitFor(() => {
      expect(sent.cancel).toStrictEqual([
        { target: target(), fields: [['reason', 'Done by hand']] },
      ]);
    });
  });

  it('[BKT-14] shows the refusal of a reason beside it, and keeps the reason', async () => {
    const user = userEvent.setup();
    const message = 'The reason contains a quotation mark ("): remove it.';
    const { container } = shown({
      cancel: [{ status: 'failed', message, fieldErrors: { reason: [message] } }],
    });
    const reason = screen.getByRole('textbox', { name: 'Reason' });

    await user.type(reason, 'He said "no"');
    await user.click(screen.getByRole('button', { name: 'Cancel request' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel the request' }));

    await waitFor(() => {
      expect(reason).toHaveAccessibleDescription(/quotation mark \("\): remove it\.$/u);
    });
    expect(reason).toHaveValue('He said "no"');
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[IHM-27] [IHM-57] offline, the three actions are unavailable and say why', () => {
    shown();

    connection(false);

    for (const name of ['Update', 'Reduce', 'Cancel request']) {
      const button = screen.getByRole('button', { name });

      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription(OFFLINE_REASON);
    }

    connection(true);

    expect(screen.getByRole('button', { name: 'Update' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Cancel request' })).toBeEnabled();
  });

  it('[CL-IHM-18] shows the request as it now stands, keeps the owner choice, and sends that version next', async () => {
    const user = userEvent.setup();
    const { container, sent } = shown({ reduce: [CURRENT] });

    await user.click(screen.getByRole('checkbox', { name: 'Public feud' }));
    await user.click(screen.getByRole('button', { name: 'Reduce' }));

    expect(await screen.findByText('Changed elsewhere')).toBeVisible();
    expect(screen.getByText('From Tue 24 Oct 2023 to Mon 2 Nov 2026')).toBeVisible();
    expect(screen.getByRole('checkbox', { name: 'Public feud' })).toBeChecked();
    await expect(violations(container)).resolves.toStrictEqual([]);

    await user.click(screen.getByRole('button', { name: 'Reduce' }));

    await waitFor(() => {
      expect(sent.reduce.map((attempt) => attempt.target)).toStrictEqual([target(), target(5)]);
    });
  });

  it('[CL-IHM-18] sends the version of the page when it shows a later one than the notice', async () => {
    const user = userEvent.setup();
    const { again, sent } = shown({ update: [CURRENT] });
    await user.click(screen.getByRole('button', { name: 'Update' }));
    expect(await screen.findByText('Changed elsewhere')).toBeVisible();

    // Another form saved meanwhile, and the page shows the request again at version 6.
    again({ version: 6 });
    await user.click(screen.getByRole('button', { name: 'Update' }));

    await waitFor(() => {
      expect(sent.update.map((attempt) => attempt.target)).toStrictEqual([target(), target(6)]);
    });
  });
});
