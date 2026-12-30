import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { paths } from '@/lib/navigation';

import { MappingChange, MappingConfirmation } from './mapping-form';

import type { MappingFormState } from './mapping-fields';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const OTHER_ID = '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b';
const BISON = 'Merrit Eskdale, Granite Falls Bison, season 2023-24';
const HERONS = 'Merrit Eskdale, Harbor City Herons, season 2023-24';
const CANDIDATES = [
  { value: 'x1', label: BISON },
  { value: 'x2', label: HERONS },
];
const CONFIRM = 'Confirm this identity';
const CHANGE = 'Change the mapping';
const QUESTION = 'Change his stats-source mapping?';
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';

/** An action that answers each submission with `answer`, and the identities it received. */
function answering(answer: MappingFormState = {}) {
  const sent: (FormDataEntryValue | null)[] = [];
  const action = async (_previous: MappingFormState, formData: FormData) => {
    sent.push(formData.get('identity'));
    await Promise.resolve();
    return answer;
  };
  return { action, sent };
}

/** The confirmation of the two candidates, `preselected` chosen at first. */
function shownConfirmation(answer?: MappingFormState, preselected?: string) {
  const { action, sent } = answering(answer);
  render(<MappingConfirmation action={action} candidates={CANDIDATES} preselected={preselected} />);
  return { user: userEvent.setup(), sent };
}

/** The change of the mapping. */
function shownChange(answer?: MappingFormState) {
  const { action, sent } = answering(answer);
  render(<MappingChange action={action} />);
  return { user: userEvent.setup(), sent };
}

/** The device losing its connection, as the browser says it. */
function goOffline(): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  act(() => {
    globalThis.dispatchEvent(new Event('offline'));
  });
}

/** Says that axe finds nothing wrong in the page as it stands. */
async function expectAccessible(): Promise<void> {
  const { violations } = await axe.run(document.body, WCAG_22_AA);
  expect(violations).toStrictEqual([]);
}

describe('MappingConfirmation', () => {
  it('[JOU-10] offers each candidate as a choice, none chosen, and sends the identity chosen', async () => {
    const { user, sent } = shownConfirmation();
    const group = screen.getByRole('radiogroup', { name: 'Candidates in the stats source' });
    const choices = within(group).getAllByRole('radio');

    expect(choices).toStrictEqual([
      screen.getByRole('radio', { name: BISON, checked: false }),
      screen.getByRole('radio', { name: HERONS, checked: false }),
    ]);
    await expectAccessible();
    await user.click(screen.getByRole('radio', { name: HERONS }));
    await user.click(screen.getByRole('button', { name: CONFIRM }));

    await waitFor(() => {
      expect(sent).toStrictEqual(['x2']);
    });
  });

  it('[CL-TRV-14] chooses the preselected candidate at first', async () => {
    const { user, sent } = shownConfirmation({}, 'x2');

    expect(screen.getByRole('radio', { name: HERONS })).toBeChecked();
    await user.click(screen.getByRole('button', { name: CONFIRM }));

    await waitFor(() => {
      expect(sent).toStrictEqual(['x2']);
    });
  });

  it('[JOU-10] shows the error of an empty choice beside the choices', async () => {
    const { user, sent } = shownConfirmation({ errors: { identity: 'Choose an identity.' } });

    await user.click(screen.getByRole('button', { name: CONFIRM }));

    const summary = await screen.findByRole('alert', { name: 'The identity was not saved' });
    expect(within(summary).getByRole('link', { name: 'Choose an identity.' })).toBeVisible();
    expect(screen.getByRole('radiogroup')).toHaveAccessibleDescription('Choose an identity.');
    expect(sent).toStrictEqual([null]);
    await expectAccessible();
  });

  it("[CL-JOU-04] keeps the choice that another player has already, and links to that player's page", async () => {
    const message = 'You already follow this identity as Corin Ashdown.';
    const followedAs = { displayName: 'Corin Ashdown', page: paths.player(OTHER_ID) };
    const { user } = shownConfirmation({ message, followedAs });

    await user.click(screen.getByRole('radio', { name: BISON }));
    await user.click(screen.getByRole('button', { name: CONFIRM }));

    expect(await screen.findByText(message)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Corin Ashdown' })).toHaveAttribute(
      'href',
      `/players/${OTHER_ID}`,
    );
    expect(screen.getByRole('radio', { name: BISON })).toBeChecked();
    await expectAccessible();
  });

  it('[IHM-58] offline, is unavailable and says why, and sends nothing', async () => {
    const { user, sent } = shownConfirmation({}, 'x1');
    goOffline();
    const confirm = screen.getByRole('button', { name: CONFIRM });

    expect(confirm).toBeDisabled();
    expect(confirm).toHaveAccessibleDescription(OFFLINE_REASON);
    await user.click(confirm);
    expect(sent).toStrictEqual([]);
    await expectAccessible();
  });
});

describe('MappingChange', () => {
  it('[JOU-12] [CL-JOU-11] says what follows before it changes anything, then sends the change once confirmed', async () => {
    const { user, sent } = shownChange();

    await user.click(screen.getByRole('button', { name: CHANGE }));
    const dialog = await screen.findByRole('alertdialog', { name: QUESTION });

    expect(dialog).toHaveAccessibleDescription(
      'The search for his identity starts again, and nothing is fetched for him until you confirm an identity.',
    );
    expect(sent).toStrictEqual([]);
    await expectAccessible();
    await user.click(within(dialog).getByRole('button', { name: CHANGE }));
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
  });

  it('[JOU-12] changes nothing when the owner keeps the mapping', async () => {
    const { user, sent } = shownChange();

    await user.click(screen.getByRole('button', { name: CHANGE }));
    const dialog = await screen.findByRole('alertdialog', { name: QUESTION });
    await user.click(within(dialog).getByRole('button', { name: 'Keep the mapping' }));

    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(sent).toStrictEqual([]);
  });

  it('[CL-IHM-19] says why a change was refused', async () => {
    const { user } = shownChange({ message: 'This item no longer exists' });

    await user.click(screen.getByRole('button', { name: CHANGE }));
    const dialog = await screen.findByRole('alertdialog', { name: QUESTION });
    await user.click(within(dialog).getByRole('button', { name: CHANGE }));

    const summary = await screen.findByRole('alert', { name: 'The identity was not saved' });
    expect(within(summary).getByText('This item no longer exists')).toBeVisible();
    await expectAccessible();
  });

  it('[IHM-58] offline, is unavailable and says why, and opens no question', async () => {
    const { user } = shownChange();
    goOffline();
    const change = screen.getByRole('button', { name: CHANGE });

    expect(change).toBeDisabled();
    expect(change).toHaveAccessibleDescription(OFFLINE_REASON);
    await user.click(change);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await expectAccessible();
  });
});
