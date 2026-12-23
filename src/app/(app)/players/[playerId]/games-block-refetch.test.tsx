import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { RefetchForm } from './games-block-refetch';

import type { RefetchState } from './games-block-actions';
import type { RefetchAction } from './games-block-refetch';
import type { SelectOption } from '@/lib/ui';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const SEASONS: readonly SelectOption[] = [
  { value: '2024-25', label: '2024-25' },
  { value: '2023-24', label: '2023-24' },
];
const GAMES: readonly SelectOption[] = [
  { value: '42', label: 'Friday 25 October 2024, time TBD' },
  { value: '41', label: 'Tuesday 22 October 2024, 01:30 Paris time — Monday evening in the US' },
];
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const REQUESTED =
  'Refetch requested: the data will be read again in the order of the other requests, as the quota allows.';
const CHOOSE_SEASON = 'Choose one of his seasons in the list.';
const NOT_CONFIGURED =
  'The stats source is not set up, so nothing can be refetched: set up its access first.';

/** The form with `seasons` and `games`, whose action answers `answer` and records what it was sent. */
function shown(
  answer: RefetchState,
  {
    seasons = SEASONS,
    games = GAMES,
  }: Readonly<{ seasons?: readonly SelectOption[]; games?: readonly SelectOption[] }> = {},
) {
  const sent: FormData[] = [];
  const action = vi.fn<RefetchAction>(async (_previous, formData) => {
    sent.push(formData);
    await Promise.resolve();
    return answer;
  });
  const view = render(<RefetchForm action={action} seasons={seasons} games={games} />);
  return { ...view, sent };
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

const submit = () => screen.getByRole('button', { name: 'Refetch the statistics' });

describe('RefetchForm', () => {
  it('[STA-44] [CL-STA-33] offers his whole history, one season or one game, the whole history chosen at first', async () => {
    const { container } = shown({ status: 'idle' });

    const group = screen.getByRole('radiogroup', { name: 'What to refetch' });
    const choices = within(group).getAllByRole('radio');

    expect(choices.map((choice) => choice.getAttribute('value'))).toStrictEqual([
      'history',
      'season',
      'game',
    ]);
    expect(within(group).getByRole('radio', { checked: true })).toHaveAccessibleName(
      'His whole history',
    );
    expect(group).toHaveAccessibleDescription(
      'A refetch reads the data again from the stats source, consolidated games included, and uses its quota. A game of an earlier season is refetched with its season.',
    );
    expect(submit()).toBeEnabled();
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[STA-44] [CL-STA-33] lists his seasons and the games of the season that the block shows', () => {
    shown({ status: 'idle' });

    expect(
      within(screen.getByRole('combobox', { name: 'Season' }))
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toStrictEqual(['2024-25', '2023-24']);
    expect(
      within(screen.getByRole('combobox', { name: 'Game' }))
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toStrictEqual(GAMES.map(({ label }) => label));
  });

  it('[CL-STA-33] offers only his whole history while he has no season and no game, with no list', async () => {
    const { container } = shown({ status: 'idle' }, { seasons: [], games: [] });

    expect(
      screen.getAllByRole('radio').map((choice) => choice.getAttribute('value')),
    ).toStrictEqual(['history']);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[CL-STA-33] offers one season without a game while the season that the block shows has no final game', () => {
    shown({ status: 'idle' }, { games: [] });

    expect(
      screen.getAllByRole('radio').map((choice) => choice.getAttribute('value')),
    ).toStrictEqual(['history', 'season']);
    expect(screen.queryByRole('combobox', { name: 'Game' })).not.toBeInTheDocument();
  });

  it('[CL-STA-33] offers one game without a season while the directory lists no season of his', () => {
    shown({ status: 'idle' }, { seasons: [] });

    expect(
      screen.getAllByRole('radio').map((choice) => choice.getAttribute('value')),
    ).toStrictEqual(['history', 'game']);
    expect(screen.queryByRole('combobox', { name: 'Season' })).not.toBeInTheDocument();
  });

  it('[STA-44] sends the scope, the season and the game chosen, and says that the refetch is requested', async () => {
    const user = userEvent.setup();
    const { container, sent } = shown({ status: 'succeeded', message: REQUESTED });

    await user.click(screen.getByRole('radio', { name: 'One season' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Season' }), '2023-24');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Game' }), '41');
    await user.click(submit());

    expect(await screen.findByText(REQUESTED)).toBeInTheDocument();
    expect(sent).toHaveLength(1);
    expect(Object.fromEntries(sent[0] ?? new FormData())).toStrictEqual({
      scope: 'season',
      season: '2023-24',
      game: '41',
    });
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[STA-44] writes a refused choice beside its list and in the summary, keeping the choice', async () => {
    const user = userEvent.setup();
    const { container } = shown({
      status: 'failed',
      message: CHOOSE_SEASON,
      fieldErrors: { season: [CHOOSE_SEASON] },
    });

    await user.click(screen.getByRole('radio', { name: 'One season' }));
    await user.click(submit());

    const summary = await screen.findByRole('alert');
    expect(within(summary).getByRole('link', { name: CHOOSE_SEASON })).toBeInTheDocument();
    // Once in the summary and once beside the list, never a third time as the form's own message.
    expect(screen.getAllByText(CHOOSE_SEASON)).toHaveLength(2);
    expect(screen.getByRole('combobox', { name: 'Season' })).toHaveAccessibleDescription(
      CHOOSE_SEASON,
    );
    expect(screen.getByRole('radio', { name: 'One season' })).toBeChecked();
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[STA-44] writes a refusal that no field explains in the summary', async () => {
    const user = userEvent.setup();
    const { container } = shown({ status: 'failed', message: NOT_CONFIGURED, fieldErrors: {} });

    await user.click(submit());

    const summary = await screen.findByRole('alert');
    expect(within(summary).getByText('The refetch was not requested')).toBeInTheDocument();
    expect(within(summary).getByText(NOT_CONFIGURED)).toBeInTheDocument();
    expect(screen.getAllByText(NOT_CONFIGURED)).toHaveLength(1);
    await waitFor(() => {
      expect(summary).toHaveFocus();
    });
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[IHM-58] offline, the refetch is unavailable and says why, and comes back with the network', async () => {
    const { container } = shown({ status: 'idle' });

    connection(false);

    expect(submit()).toBeDisabled();
    expect(submit()).toHaveAccessibleDescription(OFFLINE_REASON);
    await expect(violations(container)).resolves.toStrictEqual([]);

    connection(true);

    expect(submit()).toBeEnabled();
  });
});
