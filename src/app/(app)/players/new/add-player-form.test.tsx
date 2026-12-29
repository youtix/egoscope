import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { useRouter } from 'next/navigation';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { paths } from '@/lib/navigation';

import { AddPlayerForm } from './add-player-form';
import { NOTHING_SHOWN } from './schema';

import type { AddPlayerAction, AddPlayerFormProps } from './add-player-form';
import type { AddPlayerState } from './schema';

vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  useRouter: vi.fn(),
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

// The one script of a form that the server renders.
const INLINE_SCRIPT = /<script[^>]*>(.*?)<\/script>/su;

const OTHER_PAGE = paths.player('0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9f02');
const SEARCH = 'Find the candidates';
const SAVE = 'Add this player';
const CANDIDATES = { name: 'Candidates in the stats source' };
const LOADING =
  "The stats source's player directory is still loading. Candidates appear once it is ready.";
const LINE = 'Zeno Quarry, Harbor City Gulls, season 2025-26';
const TEAMS = [
  { teamId: 7, location: 'Harbor City', name: 'Gulls', abbreviation: 'HCG' },
  { teamId: 9, location: 'Mesa Ridge', name: 'Owls', abbreviation: 'MRO' },
];
const FOUND: AddPlayerState = {
  ...NOTHING_SHOWN,
  search: {
    status: 'searched',
    choices: [{ value: 'p04', label: LINE }],
    followed: [{ line: 'Zeno Quarrie, season 2024-25, already followed as Zen', page: OTHER_PAGE }],
  },
};

/** Has Next.js name the visit of the screen `bfcacheId`. */
function visit(bfcacheId: string): void {
  vi.mocked(useRouter).mockReturnValue({
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
    push: vi.fn(),
    refresh: vi.fn(),
    replace: vi.fn(),
    bfcacheId,
  });
}

/** The form with a search that finds and a save that answers `refused`, and the user who drives it. */
function renderForm({
  refused = FOUND,
  ...props
}: Partial<AddPlayerFormProps> & Readonly<{ refused?: AddPlayerState }> = {}) {
  const findCandidates = vi.fn<AddPlayerAction>().mockResolvedValue(FOUND);
  const addPlayer = vi.fn<AddPlayerAction>().mockResolvedValue(refused);
  const form = (
    <AddPlayerForm
      findCandidates={findCandidates}
      addPlayer={addPlayer}
      teams={TEAMS}
      isDirectoryRead
      {...props}
    />
  );
  return { ...render(form), findCandidates, addPlayer, user: userEvent.setup() };
}

/**
 * The form as the server sends it, before the page's code has loaded: its HTML, whose inline
 * script, React's own, keeps what is sent until then. `load` is that code loading.
 */
function serveForm() {
  const findCandidates = vi.fn<AddPlayerAction>().mockResolvedValue(FOUND);
  const addPlayer = vi.fn<AddPlayerAction>().mockResolvedValue(FOUND);
  const form = (
    <AddPlayerForm
      findCandidates={findCandidates}
      addPlayer={addPlayer}
      teams={TEAMS}
      isDirectoryRead
    />
  );
  const view = renderToString(form);
  const container = document.createElement('div');
  container.innerHTML = view.replace(INLINE_SCRIPT, '');
  // A script that comes from innerHTML never runs: a new one with its text does.
  const script = document.createElement('script');
  script.textContent = INLINE_SCRIPT.exec(view)?.[1] ?? '';
  document.body.append(container, script);
  onTestFinished(() => {
    container.remove();
    script.remove();
  });
  const load = async (): Promise<void> => {
    const root = await act(() => hydrateRoot(container, form));
    onTestFinished(() => {
      act(() => {
        root.unmount();
      });
    });
  };
  return { findCandidates, addPlayer, load, user: userEvent.setup() };
}

const nameField = () => screen.getByRole('textbox', { name: 'Name' });
const teamField = () => screen.getByRole('combobox', { name: 'Current team' });
type User = ReturnType<typeof userEvent.setup>;
const press = async (user: User, name: string) => user.click(screen.getByRole('button', { name }));

/** Says that axe finds nothing in the form as it stands. */
async function expectAccessible(container: HTMLElement): Promise<void> {
  await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
}

describe('AddPlayerForm', () => {
  beforeEach(() => {
    visit('_b_1_');
  });

  it('[IHM-66] [JOU-08] [CL-JOU-20] opens empty, with the current teams after a first choice that is none, and the search before the save', async () => {
    const { container } = renderForm();

    expect(nameField()).toHaveValue('');
    expect(teamField()).not.toHaveAccessibleDescription();
    expect(
      within(teamField())
        .getAllByRole<HTMLOptionElement>('option')
        .map((option) => [option.value, option.textContent]),
    ).toStrictEqual([
      ['', 'Choose his current team'],
      ['7', 'Harbor City Gulls'],
      ['9', 'Mesa Ridge Owls'],
    ]);
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toStrictEqual([
      'Name variants',
      'Add a name variant',
      SEARCH,
      SAVE,
    ]);
    await expectAccessible(container);
  });

  it('[JOU-08] [CL-JOU-20] marks the name and the team as required', () => {
    renderForm();

    expect(nameField()).toBeRequired();
    expect(teamField()).toBeRequired();
  });

  it('[IHM-66] [CL-STA-29] says that the directory is loading, offers no candidate, and says why there is no team to choose', async () => {
    const { container } = renderForm({ isDirectoryRead: false, teams: [] });

    expect(screen.getByText(LOADING)).toBeVisible();
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    expect(teamField()).toHaveAccessibleDescription(
      'The teams come from the stats source, whose first read has not finished yet.',
    );
    await expectAccessible(container);
  });

  it('[IHM-15] opens the definition of the name variants from their heading', () => {
    renderForm();

    expect(screen.getByRole('button', { name: 'Name variants' })).toHaveAttribute('popovertarget');
  });

  it('[JOU-10] [CL-JOU-04] shows the candidates found, one already followed as a link and no choice', async () => {
    const { container, user } = renderForm({ isDirectoryRead: false });

    await press(user, SEARCH);

    await screen.findByRole('radiogroup', CANDIDATES);
    expect(screen.queryByText(LOADING)).not.toBeInTheDocument();
    expect(screen.getAllByRole('radio')).toHaveLength(2);
    expect(screen.getByRole('link', { name: /already followed as Zen$/u })).toHaveAttribute(
      'href',
      OTHER_PAGE,
    );
    await expectAccessible(container);
  });

  it('[JOU-10] searches with Enter as with the button and never saves by it, then saves with the identity chosen', async () => {
    const { user, findCandidates, addPlayer } = renderForm();

    await user.type(nameField(), 'Zeno Quarry{Enter}');
    await user.click(await screen.findByRole('radio', { name: LINE }));
    expect([findCandidates.mock.calls.length, addPlayer.mock.calls.length]).toStrictEqual([1, 0]);
    await press(user, SAVE);

    await waitFor(() => {
      expect(addPlayer).toHaveBeenCalledOnce();
    });
    const [previous, formData] = addPlayer.mock.calls[0] ?? [];
    expect(previous).toStrictEqual(FOUND);
    expect([...(formData ?? [])]).toStrictEqual([
      ['displayName', 'Zeno Quarry'],
      ['team', ''],
      ['identity', 'p04'],
    ]);
    expect(findCandidates).toHaveBeenCalledOnce();
  });

  it('[JOU-10] searches with Enter after a refused save, and saves no second time', async () => {
    const message = 'Nothing is saved yet.';
    const { user, findCandidates, addPlayer } = renderForm({
      refused: { ...NOTHING_SHOWN, message },
    });
    await press(user, SAVE);
    await screen.findByText(message);

    await user.type(nameField(), 'Zeno Quarry{Enter}');

    await screen.findByRole('radiogroup', CANDIDATES);
    expect(findCandidates).toHaveBeenCalledOnce();
    expect(addPlayer).toHaveBeenCalledOnce();
  });

  it.each([
    { pressed: 'the search button', send: async (user: User) => press(user, SEARCH) },
    { pressed: 'Enter', send: async (user: User) => user.type(nameField(), '{Enter}') },
    { pressed: 'the save button', send: async (user: User) => press(user, SAVE) },
  ])(
    "[JOU-10] searches and never saves when $pressed is pressed before the page's code has loaded",
    async ({ send }) => {
      const { user, load, findCandidates, addPlayer } = serveForm();
      await user.selectOptions(teamField(), 'Harbor City Gulls');
      await user.type(nameField(), 'Zeno Quarry');
      await send(user);

      await load();

      await screen.findByRole('radiogroup', CANDIDATES);
      expect(addPlayer).not.toHaveBeenCalled();
      expect(findCandidates).toHaveBeenCalledOnce();
      expect([...(findCandidates.mock.calls[0]?.[1] ?? [])]).toStrictEqual([
        ['displayName', 'Zeno Quarry'],
        ['team', '7'],
      ]);

      await press(user, SAVE);

      await waitFor(() => {
        expect(addPlayer).toHaveBeenCalledOnce();
      });
    },
  );

  it('[CA-JOU-02] [JOU-05] shows a full list with everything typed and chosen kept', async () => {
    const message = 'The list already has 30 active players, the maximum.';
    const { container, user, addPlayer } = renderForm({ refused: { ...FOUND, message } });
    await user.type(nameField(), 'Zeno Quarry');
    await user.selectOptions(teamField(), 'Mesa Ridge Owls');
    await press(user, 'Add a name variant');
    await press(user, 'Add a name variant');
    const second = within(screen.getByRole('group', { name: 'Name variant 2' }));
    await user.selectOptions(second.getByRole('combobox', { name: 'Kind' }), 'Nickname');
    await user.type(second.getByRole('textbox', { name: 'Text' }), 'Zen');
    await user.click(second.getByRole('checkbox', { name: 'Ambiguous' }));
    const first = within(screen.getByRole('group', { name: 'Name variant 1' }));
    await user.click(first.getByRole('button', { name: 'Remove this name variant' }));
    await press(user, SEARCH);
    await user.click(await screen.findByRole('radio', { name: LINE }));

    await press(user, SAVE);

    const summary = await screen.findByRole('alert', { name: 'The player was not added' });
    expect(summary).toHaveTextContent(message);
    // The next save sends what the form still holds.
    await press(user, SAVE);
    await waitFor(() => {
      expect(addPlayer).toHaveBeenCalledTimes(2);
    });
    expect([...(addPlayer.mock.calls[1]?.[1] ?? [])]).toStrictEqual([
      ['displayName', 'Zeno Quarry'],
      ['variant-0-kind', 'nickname'],
      ['variant-0-text', 'Zen'],
      ['variant-0-ambiguous', 'on'],
      ['team', '9'],
      ['identity', 'p04'],
    ]);
    await expectAccessible(container);
  });

  it('[JOU-09] [CL-JOU-04] names the players who share a name before anything is saved, and hands what it showed to the next save', async () => {
    const refused: AddPlayerState = {
      ...NOTHING_SHOWN,
      message: 'Nothing is saved yet.',
      sharedNames: [{ text: 'Zen', displayName: 'Orrin Thistlewood', page: OTHER_PAGE }],
      flagged: ['a key'],
    };
    const { container, user, addPlayer } = renderForm({ refused });

    await press(user, SAVE);

    const link = await screen.findByRole('link', { name: 'Shared with Orrin Thistlewood' });
    expect(link).toHaveAttribute('href', OTHER_PAGE);
    await expectAccessible(container);
    await press(user, SAVE);
    await waitFor(() => {
      expect(addPlayer).toHaveBeenCalledTimes(2);
    });
    expect(addPlayer.mock.calls[1]?.[0]).toStrictEqual(refused);
  });

  it('[JOU-08] [JOU-10] shows each error beside its field, that of the identity with the candidates', async () => {
    const errors = {
      displayName: 'Enter his name.',
      team: 'Choose the team.',
      identity: 'Find the candidates again.',
    };
    const { container, user } = renderForm({ refused: { ...FOUND, errors } });

    await press(user, SAVE);

    await screen.findByRole('alert', { name: 'The player was not added' });
    expect(nameField()).toHaveAccessibleDescription(errors.displayName);
    expect(teamField()).toHaveAccessibleDescription(errors.team);
    expect(screen.getByRole('radiogroup', CANDIDATES)).toHaveAccessibleDescription(errors.identity);
    await expectAccessible(container);
  });

  it('[CA-JOU-08] names the player who already has the identity, and links to the page of that player', async () => {
    const message = 'You already follow this player as Zen, so nothing was added.';
    const { container, user } = renderForm({
      refused: { ...FOUND, message, followedPage: OTHER_PAGE },
    });

    await press(user, SAVE);

    expect(await screen.findByText(message)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Open the player page' })).toHaveAttribute(
      'href',
      OTHER_PAGE,
    );
    await expectAccessible(container);
  });

  it('[IHM-58] offline, says why the search and the save are unavailable, and sends nothing, not even with Enter', async () => {
    const { container, user, findCandidates, addPlayer } = renderForm();

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => {
      globalThis.dispatchEvent(new Event('offline'));
    });
    await user.type(nameField(), 'Zeno Quarry{Enter}');

    for (const name of [SEARCH, SAVE]) {
      expect(screen.getByRole('button', { name })).toBeDisabled();
      expect(screen.getByRole('button', { name })).toHaveAccessibleDescription(
        'Unavailable offline: connect to the internet to do this.',
      );
    }
    expect([findCandidates.mock.calls, addPlayer.mock.calls]).toStrictEqual([[], []]);
    await expectAccessible(container);
  });

  it('starts afresh at a new visit of the screen, and keeps the input through a refresh', async () => {
    const { user, rerender, findCandidates, addPlayer } = renderForm();
    const props = { findCandidates, addPlayer, teams: TEAMS, isDirectoryRead: true };
    await user.type(nameField(), 'Zeno Quarry');

    rerender(<AddPlayerForm {...props} />);
    expect(nameField()).toHaveValue('Zeno Quarry');

    visit('_b_2_');
    rerender(<AddPlayerForm {...props} />);
    expect(nameField()).toHaveValue('');
  });
});
