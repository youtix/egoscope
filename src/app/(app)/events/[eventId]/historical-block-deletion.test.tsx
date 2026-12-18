import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { HistoricalDeletion } from './historical-block-deletion';

import type { DeletionState, DeletionTarget } from './historical-block-actions';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const EVENT_ID = 5;
const VERSION = 3;
const REASONS = [
  { value: 'inaccurate_fact_or_false_source', label: 'Inaccurate fact or false source' },
  { value: 'outside_type_criteria', label: "Outside the type's criteria" },
  { value: 'duplicate', label: 'Duplicate' },
  { value: 'other', label: 'Other' },
] as const;
const REMINDER = 'An event is never deleted because of the game that followed it.';
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const IDLE: DeletionState = { status: 'idle' };
// Spaces alone, a precision that the action refuses.
const BLANK = ' '.repeat(3);

/** The form, its action answering each attempt with the next of `answers`, and what it received. */
function shown(...answers: readonly DeletionState[]) {
  const sent: Readonly<{ target: DeletionTarget; reason: unknown; detail: unknown }>[] = [];
  const action = vi.fn(async (target: DeletionTarget, _previous: DeletionState, data: FormData) => {
    sent.push({ target, reason: data.get('reason'), detail: data.get('detail') });
    await Promise.resolve();
    return answers[sent.length - 1] ?? IDLE;
  });
  const at = (version: number) => (
    <HistoricalDeletion action={action} eventId={EVENT_ID} version={version} reasons={REASONS} />
  );
  const view = render(at(VERSION));
  /** The page read again, showing the event at `version`. */
  const readAgainAt = (version: number) => {
    view.rerender(at(version));
  };
  return { ...view, sent, readAgainAt };
}

/** Opens Delete and agrees to the first question. */
async function agreeOnce(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await user.click(screen.getByRole('button', { name: 'Delete' }));
  const first = await screen.findByRole('alertdialog', { name: 'Delete this event?' });
  await user.click(within(first).getByRole('button', { name: 'Continue deleting' }));
  return screen.findByRole('alertdialog', { name: 'Delete this event for good?' });
}

/** Opens Delete and agrees to both questions. */
async function deleteForGood(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  const second = await agreeOnce(user);
  await user.click(within(second).getByRole('button', { name: 'Delete the event for good' }));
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

describe('the deletion of a historical event', () => {
  it('[CA-IMP-20] [IMP-33] asks for a reason of the closed list, in its order, under the reminder about the game that followed', () => {
    shown();
    const reasons = screen.getByRole('radiogroup', { name: 'Reason' });

    expect(reasons).toHaveAccessibleDescription(REMINDER);
    expect(
      within(reasons)
        .getAllByRole('radio')
        .map((radio) => radio.getAttribute('value')),
    ).toStrictEqual(REASONS.map(({ value }) => value));
    expect(
      REASONS.map(({ label }) => within(reasons).getByRole('radio', { name: label })),
    ).toStrictEqual(within(reasons).getAllByRole('radio'));
    expect(screen.getByRole('textbox', { name: 'Precision' })).toHaveAccessibleDescription(
      'Required for the reason Other: say in a few words why.',
    );
  });

  it('[CA-IMP-20] [IMP-33] asks twice, saying what follows, and sends nothing before the second agreement', async () => {
    const user = userEvent.setup();
    const { sent } = shown();

    await user.click(screen.getByRole('button', { name: 'Delete' }));

    expect(
      await screen.findByRole('alertdialog', { name: 'Delete this event?' }),
    ).toHaveAccessibleDescription(
      "The event leaves the counts, and the player's profiles of its type are calculated again. Its case goes with it when it holds no other event. The import history keeps a trace of the deletion.",
    );

    await user.click(screen.getByRole('button', { name: 'Continue deleting' }));

    expect(
      await screen.findByRole('alertdialog', { name: 'Delete this event for good?' }),
    ).toHaveAccessibleDescription(
      'A deleted event cannot be brought back: only a new import can add it again.',
    );
    expect(sent).toStrictEqual([]);
  });

  it('[CA-IMP-20] [IMP-33] sends the chosen reason, the precision and the version that the page showed once both questions are agreed to', async () => {
    const user = userEvent.setup();
    const { sent } = shown();

    await user.click(screen.getByRole('radio', { name: 'Other' }));
    await user.type(screen.getByRole('textbox', { name: 'Precision' }), 'Reported twice');
    await deleteForGood(user);

    await waitFor(() => {
      expect(sent).toStrictEqual([
        {
          target: { eventId: EVENT_ID, expectedVersion: VERSION },
          reason: 'other',
          detail: 'Reported twice',
        },
      ]);
    });
  });

  it('[IMP-33] deletes nothing when the owner keeps the event', async () => {
    const user = userEvent.setup();
    const { sent } = shown();

    await user.click(screen.getByRole('button', { name: 'Delete' }));
    const first = await screen.findByRole('alertdialog', { name: 'Delete this event?' });
    await user.click(within(first).getByRole('button', { name: 'Keep the event' }));

    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(sent).toStrictEqual([]);
  });

  it('[CA-IMP-20] [IHM-58] [IHM-57] offline, Delete is unavailable and says why, and nothing is sent', async () => {
    const user = userEvent.setup();
    const { sent } = shown();

    connection(false);
    const trigger = screen.getByRole('button', { name: 'Delete' });

    expect(trigger).toBeDisabled();
    expect(trigger).toHaveAccessibleDescription(OFFLINE_REASON);

    await user.click(trigger);

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(sent).toStrictEqual([]);
  });

  it('[IHM-58] offers Delete again once the device is back online', () => {
    shown();
    connection(false);
    connection(true);

    expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled();
    expect(screen.queryByText(OFFLINE_REASON)).not.toBeInTheDocument();
  });

  it('[IMP-33] shows the errors of a refused precision in the summary and beside its field, as one text', async () => {
    const user = userEvent.setup();
    const quoted = 'The precision contains a quotation mark ("): remove it.';
    const tooLong = 'The precision has 201 characters, more than the maximum of 200: shorten it.';
    const message = `${quoted} ${tooLong}`;
    shown({ status: 'failed', message, fieldErrors: { detail: [quoted, tooLong] } });

    await user.click(screen.getByRole('radio', { name: 'Other' }));
    await deleteForGood(user);
    const summary = await screen.findByRole('alert');

    expect(summary).toHaveAccessibleName('The event was not deleted');
    expect(
      within(summary)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toStrictEqual([message]);
    // Once in the summary, once beside the field, and not as a message on the whole form.
    expect(screen.getAllByText(message)).toHaveLength(2);
  });

  it('[CL-IHM-18] keeps what was typed and chosen when the action refuses it', async () => {
    const user = userEvent.setup();
    const message = 'Write a short precision: the reason Other requires one.';
    shown({ status: 'failed', message, fieldErrors: { detail: [message] } });

    await user.click(screen.getByRole('radio', { name: 'Other' }));
    await user.type(screen.getByRole('textbox', { name: 'Precision' }), BLANK);
    await deleteForGood(user);
    await screen.findByRole('alert');

    expect(screen.getByRole('textbox', { name: 'Precision' })).toHaveValue(BLANK);
    expect(screen.getByRole('radio', { name: 'Other' })).toBeChecked();
  });

  it('[IMP-33] shows a refusal that no field explains as the message of the form', async () => {
    const user = userEvent.setup();
    const message =
      "This event no longer exists: it was deleted or withdrawn elsewhere. Open the player's page to see his events.";
    shown({ status: 'failed', message, fieldErrors: {} });

    await user.click(screen.getByRole('radio', { name: 'Duplicate' }));
    await deleteForGood(user);
    const summary = await screen.findByRole('alert');

    expect(within(summary).getByText(message)).toBeInTheDocument();
    expect(within(summary).queryAllByRole('link')).toStrictEqual([]);
  });

  describe('an event that changed meanwhile', () => {
    const changed: DeletionState = {
      status: 'changed_elsewhere',
      message: 'This item was changed elsewhere.',
      current: {
        version: VERSION + 1,
        facts: [
          ['Description', 'The player answered every outlet on the same day.'],
          ['Research confidence', 'Low'],
        ],
      },
    };

    it('[CL-IHM-18] shows the event as it now stands, beside the reason that the owner chose', async () => {
      const user = userEvent.setup();
      const { container } = shown(changed);

      await user.click(screen.getByRole('radio', { name: 'Duplicate' }));
      await deleteForGood(user);
      const notice = await screen.findByRole('alert');

      expect(within(notice).getByRole('heading', { level: 2 })).toHaveTextContent(
        'Changed elsewhere',
      );
      expect(within(notice).getByRole('heading', { level: 3 })).toHaveTextContent(
        'Current version',
      );
      expect(
        within(notice)
          .getAllByRole('definition')
          .map((value) => value.textContent),
      ).toStrictEqual(['The player answered every outlet on the same day.', 'Low']);
      expect(screen.getByRole('radio', { name: 'Duplicate' })).toBeChecked();
      expect(await violations(container)).toStrictEqual([]);
    });

    it('[CL-IHM-18] deletes the version now shown at the next attempt', async () => {
      const user = userEvent.setup();
      const { sent } = shown(changed);

      await user.click(screen.getByRole('radio', { name: 'Duplicate' }));
      await deleteForGood(user);
      await screen.findByText('This item was changed elsewhere.');
      await deleteForGood(user);

      await waitFor(() => {
        expect(sent).toHaveLength(2);
      });
      expect(sent.map(({ target }) => target.expectedVersion)).toStrictEqual([
        VERSION,
        VERSION + 1,
      ]);
    });

    it('[CL-IHM-18] keeps deleting the version last shown after a later refusal', async () => {
      const user = userEvent.setup();
      const message = 'Write a short precision: the reason Other requires one.';
      const { sent } = shown(changed, {
        status: 'failed',
        message,
        fieldErrors: { detail: [message] },
      });

      await user.click(screen.getByRole('radio', { name: 'Other' }));
      await deleteForGood(user);
      await screen.findByText('This item was changed elsewhere.');
      await deleteForGood(user);
      await screen.findAllByText(message);
      await user.type(screen.getByRole('textbox', { name: 'Precision' }), 'Reported twice');
      await deleteForGood(user);

      await waitFor(() => {
        expect(sent).toHaveLength(3);
      });
      expect(sent.map(({ target }) => target.expectedVersion)).toStrictEqual([
        VERSION,
        VERSION + 1,
        VERSION + 1,
      ]);
    });

    it('[CL-IHM-18] deletes the version of the page read again after the notice', async () => {
      const user = userEvent.setup();
      const { sent, readAgainAt } = shown(changed);

      await user.click(screen.getByRole('radio', { name: 'Duplicate' }));
      await deleteForGood(user);
      await screen.findByText('This item was changed elsewhere.');
      readAgainAt(VERSION + 2);
      await deleteForGood(user);

      await waitFor(() => {
        expect(sent).toHaveLength(2);
      });
      expect(sent.map(({ target }) => target.expectedVersion)).toStrictEqual([
        VERSION,
        VERSION + 2,
      ]);
    });
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules online, offline and with a question open', async () => {
    const user = userEvent.setup();
    const { container } = shown();

    expect(await violations(container)).toStrictEqual([]);

    await agreeOnce(user);

    expect(await violations(document.body)).toStrictEqual([]);

    await user.keyboard('{Escape}');
    connection(false);

    expect(await violations(container)).toStrictEqual([]);
  });
});
