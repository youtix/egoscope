import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { RefetchForm } from './refetch-form';

import type { RefetchAction, RefetchOptions } from './refetch-form';
import type { ActionState } from '@/lib/result';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const LATEST_GAME = 'Redstone Comets at Pine Valley Lynx, Tue 24 Nov 2026, 19:00';
const OPTIONS: RefetchOptions = {
  games: [
    { value: '42', label: LATEST_GAME },
    { value: '41', label: 'Harbor City Herons at Redstone Comets, Fri 20 Nov 2026, time TBD' },
  ],
  seasons: [
    { value: '2026-27', label: '2026-27' },
    { value: '2025-26', label: '2025-26' },
  ],
  players: [
    { value: 'a1', label: 'Ansel Varga' },
    { value: 'd4', label: 'Dario Castell' },
  ],
};
const IDLE: ActionState = { status: 'idle' };
const REQUESTED =
  'Refetch requested: the data will be read again from Sun 8 Nov 2026, 12:00, in the order of the other requests, as the quota allows.';
const NOT_CONFIGURED =
  'The stats source is not set up, so nothing can be refetched: set up its access first.';
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
// Each scope with its radio button, its list, the choice made there and what is then sent.
const SCOPES = [
  {
    scope: 'game',
    radio: 'One recent game',
    list: 'Game',
    choice: LATEST_GAME,
    value: '42',
    refusal: 'Choose one of the games of the list.',
  },
  {
    scope: 'season',
    radio: 'One season',
    list: 'Season',
    choice: '2025-26',
    value: '2025-26',
    refusal: 'Choose one of the seasons of the list.',
  },
  {
    scope: 'history',
    radio: 'The whole history of one player',
    list: 'Player',
    choice: 'Dario Castell',
    value: 'd4',
    refusal: 'Choose one of the players of the list.',
  },
] as const;

/** The form with `options`, whose action answers `answer` and records what it was sent. */
function shown(answer: ActionState, options: RefetchOptions = OPTIONS) {
  const sent: FormData[] = [];
  const action = vi.fn<RefetchAction>(async (_previous, formData) => {
    sent.push(formData);
    await Promise.resolve();
    return answer;
  });
  const view = render(<RefetchForm action={action} {...options} />);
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
const list = (name: string) => screen.getByRole('combobox', { name });
const radios = () => screen.getAllByRole('radio').map((radio) => radio.getAttribute('value'));
const lists = () => screen.getAllByRole('combobox').map((shownList) => shownList.id);

describe('RefetchForm', () => {
  it('[STA-44] [CL-STA-33] offers a recent game, a season or a whole history, the first checked', () => {
    shown(IDLE);

    const group = screen.getByRole('radiogroup', { name: 'What to refetch' });
    expect(radios()).toStrictEqual(['game', 'season', 'history']);
    expect(within(group).getByRole('radio', { checked: true })).toHaveAccessibleName(
      'One recent game',
    );
    expect(group).toHaveAccessibleDescription(
      'A refetch reads the data again from the stats source, consolidated games included, and uses its quota. An older game is refetched with its season, or from the page of its player.',
    );
  });

  it('[STA-44] asks for a choice in each list, with none made at first', async () => {
    const { container } = shown(IDLE);

    expect(list('Game')).toHaveDisplayValue('Choose a game');
    expect(list('Season')).toHaveDisplayValue('Choose a season');
    expect(list('Player')).toHaveDisplayValue('Choose a player');
    expect(submit()).toBeEnabled();
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[IHM-15] opens the definition of a followed player from the label of the list of players', async () => {
    const user = userEvent.setup();
    shown(IDLE);

    await user.click(screen.getByRole('button', { name: 'Player' }));

    expect(screen.getByText('An NBA player you put on the follow list.')).toBeInTheDocument();
  });

  it.each([
    { missing: 'games', scopes: ['season', 'history'], first: 'One season' },
    { missing: 'seasons', scopes: ['game', 'history'], first: 'One recent game' },
    { missing: 'players', scopes: ['game', 'season'], first: 'One recent game' },
  ])(
    '[STA-44] leaves out the scope and the list of the $missing when there are none',
    async ({ missing, scopes, first }) => {
      const { container } = shown(IDLE, { ...OPTIONS, [missing]: [] });

      expect(radios()).toStrictEqual(scopes);
      expect(screen.getByRole('radio', { checked: true })).toHaveAccessibleName(first);
      expect(lists()).toHaveLength(2);
      await expect(violations(container)).resolves.toStrictEqual([]);
    },
  );

  it.each(SCOPES)(
    '[STA-44] sends the scope $scope with the choice of its list, and says from when the data is read again',
    async ({ scope, radio, list: name, choice, value }) => {
      const user = userEvent.setup();
      const { container, sent } = shown({ status: 'succeeded', message: REQUESTED });
      // Rendered before any answer, so that a screen reader hears the message when it comes.
      const notice = screen.getByRole('status');
      expect(notice).toBeEmptyDOMElement();

      await user.click(screen.getByRole('radio', { name: radio }));
      await user.selectOptions(list(name), choice);
      await user.click(submit());

      await waitFor(() => {
        expect(notice).toHaveTextContent(REQUESTED);
      });
      expect(sent.map((formData) => Object.fromEntries(formData))).toStrictEqual([
        {
          game: '',
          season: '',
          player: '',
          scope,
          [scope === 'history' ? 'player' : scope]: value,
        },
      ]);
      await expect(violations(container)).resolves.toStrictEqual([]);
    },
  );

  it.each(SCOPES)(
    '[STA-44] writes the refusal of the scope $scope beside its list and in the summary, and keeps the choice',
    async ({ scope, radio, list: name, choice, value, refusal }) => {
      const user = userEvent.setup();
      const field = scope === 'history' ? 'player' : scope;
      const { container } = shown({
        status: 'failed',
        message: refusal,
        fieldErrors: { [field]: [refusal] },
      });

      await user.click(screen.getByRole('radio', { name: radio }));
      await user.selectOptions(list(name), choice);
      await user.click(submit());

      const summary = await screen.findByRole('alert');
      expect(within(summary).getByRole('link', { name: refusal })).toBeInTheDocument();
      expect(list(name)).toHaveAccessibleDescription(refusal);
      expect(list(name)).toHaveValue(value);
      expect(screen.getByRole('radio', { name: radio })).toBeChecked();
      await expect(violations(container)).resolves.toStrictEqual([]);
    },
  );

  it('[STA-44] writes a refused scope beside the question and in the summary, and keeps the choice', async () => {
    const user = userEvent.setup();
    const refusal =
      'Choose what to refetch: one game, one season or the whole history of one player.';
    const { container } = shown({
      status: 'failed',
      message: refusal,
      fieldErrors: { scope: [refusal] },
    });

    await user.click(screen.getByRole('radio', { name: 'One season' }));
    await user.click(submit());

    const summary = await screen.findByRole('alert');
    expect(within(summary).getByRole('link', { name: refusal })).toBeInTheDocument();
    const group = screen.getByRole('radiogroup', { name: 'What to refetch' });
    expect(within(group).getByText(refusal)).toBeInTheDocument();
    // Never a third time as the message of the whole form.
    expect(screen.getAllByText(refusal)).toHaveLength(2);
    expect(screen.getByRole('radio', { name: 'One season' })).toBeChecked();
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[STA-44] writes a refusal that no field explains in the summary alone', async () => {
    const user = userEvent.setup();
    const { container } = shown({ status: 'failed', message: NOT_CONFIGURED, fieldErrors: {} });

    await user.selectOptions(list('Game'), LATEST_GAME);
    await user.click(submit());

    const summary = await screen.findByRole('alert');
    expect(within(summary).getByText('The refetch was not requested')).toBeInTheDocument();
    expect(within(summary).getByText(NOT_CONFIGURED)).toBeInTheDocument();
    expect(screen.getAllByText(NOT_CONFIGURED)).toHaveLength(1);
    expect(list('Game')).toHaveValue('42');
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[IHM-58] [IHM-70] offline, cannot be sent and says why', async () => {
    const user = userEvent.setup();
    const { container, sent } = shown(IDLE);

    connection(false);

    expect(submit()).toBeDisabled();
    expect(submit()).toHaveAccessibleDescription(OFFLINE_REASON);
    await user.click(submit());
    expect(sent).toStrictEqual([]);
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[IHM-58] sends nothing by itself when the network returns, and keeps the choice', async () => {
    const user = userEvent.setup();
    const { sent } = shown(IDLE);
    await user.selectOptions(list('Game'), LATEST_GAME);
    connection(false);

    connection(true);

    expect(submit()).toBeEnabled();
    expect(sent).toStrictEqual([]);
    expect(list('Game')).toHaveValue('42');
  });
});
