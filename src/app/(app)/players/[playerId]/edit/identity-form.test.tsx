import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { useRouter } from 'next/navigation';
import { Activity } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { paths } from '@/lib/navigation';

import { IdentityForm } from './identity-form';

import type { IdentityAction } from './identity-form';
import type { IdentityFormState, IdentityToEdit } from './schema';

vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  useRouter: vi.fn(),
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

const PLAYER = '0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9f01';
const OTHER = '0f6c2a4e-8b1d-4c3f-9a7e-5d2b1c0e9f02';
const SAVE = 'Save the identity';
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const IDENTITY: IdentityToEdit = {
  playerId: PLAYER,
  displayName: 'Ansel Varga',
  variants: [
    { kind: 'nickname', text: 'The Anchor', isAmbiguous: true },
    { kind: 'spelling', text: 'Varga', isAmbiguous: false },
  ],
  shown: { version: 3, birthday: { month: 10, day: 26 }, teamId: 7 },
  playerPage: paths.player(PLAYER),
  teams: [
    { value: '', label: 'Without team' },
    { value: '7', label: 'Harbor City Gulls' },
    { value: '9', label: 'Mesa Ridge Owls' },
  ],
};
const OPENED: IdentityFormState = { playerId: PLAYER, shown: IDENTITY.shown };

// The player once a save has renamed him, as the server then gives him to the screen.
const RENAMED: IdentityToEdit = {
  ...IDENTITY,
  displayName: 'Ansel Varga Jr',
  variants: [...IDENTITY.variants, { kind: 'spelling', text: 'Ansel Varga', isAmbiguous: false }],
  shown: { version: 4, birthday: { month: 3, day: 14 }, teamId: 9 },
};
// The names that Next.js gives two visits of the screen: a link or a redirect opens another
// visit, while Back and a refresh keep the one they had.
const FIRST_VISIT = '_b_1_';
const SECOND_VISIT = '_b_2_';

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

/** The form as Next.js keeps it: hidden, never unmounted, while the owner is on another screen. */
function KeptForm({
  action,
  identity = IDENTITY,
  mode = 'visible',
}: Readonly<{
  action: IdentityAction;
  identity?: IdentityToEdit;
  mode?: 'visible' | 'hidden';
}>) {
  return (
    <Activity mode={mode}>
      <IdentityForm action={action} identity={identity} />
    </Activity>
  );
}

/** The form for `IDENTITY`, sending its submissions to `action`. */
function renderForm(action: IdentityAction, identity: IdentityToEdit = IDENTITY) {
  return render(<IdentityForm action={action} identity={identity} />);
}

/** The group of the variant at `position`, counted from 1. */
const variantGroup = (position: number) =>
  screen.getByRole('group', { name: `Name variant ${String(position)}` });

/** The kind, text and ambiguous mark that the variant at `position` shows. */
function variantOf(position: number) {
  const group = within(variantGroup(position));
  return [
    group.getByRole<HTMLSelectElement>('combobox', { name: 'Kind' }).value,
    group.getByRole<HTMLInputElement>('textbox', { name: 'Text' }).value,
    group.getByRole<HTMLInputElement>('checkbox', { name: 'Ambiguous' }).checked,
  ];
}

/** What the fields of the form show: the name, the texts of the variants, the team, the birthday. */
const shownFields = () => [
  screen.getByRole<HTMLInputElement>('textbox', { name: 'Name' }).value,
  screen.getAllByRole<HTMLInputElement>('textbox', { name: 'Text' }).map((text) => text.value),
  screen.getByRole<HTMLSelectElement>('combobox', { name: 'Current team' }).value,
  screen.getByRole<HTMLSelectElement>('combobox', { name: 'Birthday' }).value,
];
// What they show of `RENAMED`.
const RENAMED_FIELDS = ['Ansel Varga Jr', ['The Anchor', 'Varga', 'Ansel Varga'], '9', '03-14'];

/** Submits the form and gives what the action was sent: its state and its fields. */
async function submitted(
  user: ReturnType<typeof userEvent.setup>,
  action: ReturnType<typeof vi.fn<IdentityAction>>,
) {
  await user.click(screen.getByRole('button', { name: SAVE }));
  await waitFor(() => {
    expect(action).toHaveBeenCalled();
  });
  const [previous, formData] = action.mock.calls.at(-1) ?? [];
  return { previous, fields: formData === undefined ? [] : [...formData] };
}

describe('IdentityForm', () => {
  beforeEach(() => {
    visit(FIRST_VISIT);
  });

  it('[JOU-12] [JOU-09] shows his name and his variants with their kind and ambiguous mark', async () => {
    const { container } = renderForm(vi.fn<IdentityAction>());

    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Ansel Varga');
    expect([variantOf(1), variantOf(2)]).toStrictEqual([
      ['nickname', 'The Anchor', true],
      ['spelling', 'Varga', false],
    ]);
    expect(screen.queryByRole('group', { name: 'Name variant 3' })).not.toBeInTheDocument();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[CL-JOU-16] [CL-JOU-20] shows his team, and his birthday as a day and month, never a year', () => {
    renderForm(vi.fn<IdentityAction>());

    const birthday = screen.getByRole('combobox', { name: 'Birthday' });
    expect(screen.getByRole('combobox', { name: 'Current team' })).toHaveValue('7');
    expect(within(birthday).getByRole('option', { selected: true })).toHaveTextContent(
      '26 October',
    );
    expect(
      within(birthday)
        .getAllByRole('option')
        .map((option) => option.textContent)
        .slice(0, 3),
    ).toStrictEqual(['Not recorded', '1 January', '2 January']);
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
  });

  it('[CL-JOU-16] [CL-JOU-20] says beside the birthday that no year is kept, and beside the team what another one records', () => {
    renderForm(vi.fn<IdentityAction>());

    expect(screen.getByRole('combobox', { name: 'Birthday' })).toHaveAccessibleDescription(
      'Day and month only: the year is never recorded.',
    );
    expect(screen.getByRole('combobox', { name: 'Current team' })).toHaveAccessibleDescription(
      'Another team, or Without team, records a team change that you entered.',
    );
  });

  it('[IHM-15] renders the heading of the name variants as the glossary term that opens its definition', () => {
    renderForm(vi.fn<IdentityAction>());

    const button = screen.getByRole('button', { name: 'Name variants' });
    const opened = screen.getByText(
      'The display name, spelling variants and nicknames under which the press names a followed player.',
      { exact: true },
    );
    expect(button).toHaveAttribute('popovertarget', opened.id);
  });

  it('[JOU-12] [CL-JOU-20] sends the name, the variants kept and added in entry order, the team and the birthday', async () => {
    const user = userEvent.setup();
    const action = vi.fn<IdentityAction>().mockResolvedValue(OPENED);
    renderForm(action);

    await user.clear(screen.getByRole('textbox', { name: 'Name' }));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Ansel V. Varga');
    await user.click(
      within(variantGroup(1)).getByRole('button', { name: 'Remove this name variant' }),
    );
    await user.click(screen.getByRole('button', { name: 'Add a name variant' }));
    expect(variantOf(2)).toStrictEqual(['spelling', '', false]);
    await user.selectOptions(
      within(variantGroup(2)).getByRole('combobox', { name: 'Kind' }),
      'Nickname',
    );
    await user.type(within(variantGroup(2)).getByRole('textbox', { name: 'Text' }), 'AV');
    await user.click(within(variantGroup(2)).getByRole('checkbox', { name: 'Ambiguous' }));
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Current team' }),
      'Without team',
    );
    await user.selectOptions(screen.getByRole('combobox', { name: 'Birthday' }), '29 February');

    const { previous, fields } = await submitted(user, action);

    expect(previous).toStrictEqual(OPENED);
    expect(fields).toStrictEqual([
      ['displayName', 'Ansel V. Varga'],
      ['variant-0-kind', 'spelling'],
      ['variant-0-text', 'Varga'],
      ['variant-1-kind', 'nickname'],
      ['variant-1-text', 'AV'],
      ['variant-1-ambiguous', 'on'],
      ['team', ''],
      ['birthday', '02-29'],
    ]);
  });

  it('[JOU-09] removes only the variant row it is asked to, among rows added one after another', async () => {
    const user = userEvent.setup();
    const action = vi.fn<IdentityAction>().mockResolvedValue(OPENED);
    renderForm(action);
    const add = screen.getByRole('button', { name: 'Add a name variant' });

    await user.click(add);
    await user.type(within(variantGroup(3)).getByRole('textbox', { name: 'Text' }), 'Ansie');
    await user.click(add);
    await user.type(within(variantGroup(4)).getByRole('textbox', { name: 'Text' }), 'Big V');
    await user.click(
      within(variantGroup(3)).getByRole('button', { name: 'Remove this name variant' }),
    );
    const { fields } = await submitted(user, action);

    expect(fields.filter(([name]) => name.endsWith('-text'))).toStrictEqual([
      ['variant-0-text', 'The Anchor'],
      ['variant-1-text', 'Varga'],
      ['variant-2-text', 'Big V'],
    ]);
  });

  it('[CL-JOU-16] shows what the birthday change adds and drops, keeping every typed value', async () => {
    const user = userEvent.setup();
    const counts = { eventsAdded: 3, casesAdded: 1, eventsDropped: 2, casesDropped: 0 };
    const action = vi
      .fn<IdentityAction>()
      .mockResolvedValue({ ...OPENED, preview: { birthday: { month: 10, day: 23 }, counts } });
    const { container } = renderForm(action);
    await user.type(screen.getByRole('textbox', { name: 'Name' }), ' Jr');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Birthday' }), '23 October');

    await submitted(user, action);

    expect(
      await screen.findByText(
        'This birthday change adds 3 birthday events and 1 case, and drops 2 events and 0 cases. Save the identity to apply it.',
      ),
    ).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Ansel Varga Jr');
    expect(screen.getByRole('combobox', { name: 'Birthday' })).toHaveValue('10-23');
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[JOU-12] [CL-JOU-13] shows each refused field with what to put right', async () => {
    const user = userEvent.setup();
    const errors = {
      displayName: 'Enter his name as the press most often writes it.',
      'variant-1-text': 'This is already one of his names: change it or remove it.',
    };
    const action = vi.fn<IdentityAction>().mockResolvedValue({ ...OPENED, errors });
    const { container } = renderForm(action);

    await submitted(user, action);

    const summary = await screen.findByRole('alert');
    expect(summary).toHaveTextContent('The identity was not saved');
    expect(
      within(variantGroup(2)).getByRole('textbox', { name: 'Text' }),
    ).toHaveAccessibleDescription('This is already one of his names: change it or remove it.');
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[CL-IHM-19] says in the summary why a save wrote nothing, keeping the owner’s input', async () => {
    const user = userEvent.setup();
    const message = 'This item no longer exists';
    const action = vi.fn<IdentityAction>().mockResolvedValue({ ...OPENED, message });
    const { container } = renderForm(action);
    await user.type(screen.getByRole('textbox', { name: 'Name' }), ' Jr');

    await submitted(user, action);

    const summary = await screen.findByRole('alert');
    expect(summary).toHaveTextContent('The identity was not saved');
    expect(summary).toHaveTextContent(message);
    expect(screen.queryByText('Identity saved.')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Ansel Varga Jr');
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[CL-IHM-18] [IHM-15] shows the player as he now stands beside the owner’s kept input, its term of the name variants first on the screen', async () => {
    const user = userEvent.setup();
    const current = {
      displayName: 'Ansel Q. Varga',
      variants: [
        { kind: 'spelling', text: 'Ansel Varga', isAmbiguous: false },
        { kind: 'nickname', text: 'The Anchor', isAmbiguous: true },
      ],
      birthday: null,
      teamId: 9,
    } as const;
    const action = vi.fn<IdentityAction>().mockResolvedValue({ ...OPENED, current });
    const { container } = renderForm(action);
    await user.type(screen.getByRole('textbox', { name: 'Name' }), ' Jr');

    await submitted(user, action);

    const notice = await screen.findByRole('alert');
    expect(within(notice).getByRole('heading', { name: 'Changed elsewhere' })).toBeVisible();
    expect(
      within(notice)
        .getAllByRole('definition')
        .map((item) => item.textContent),
    ).toStrictEqual([
      'Ansel Q. Varga',
      'Ansel Varga (Spelling variant, not ambiguous)The Anchor (Nickname, ambiguous)',
      'Not recorded',
      'Mesa Ridge Owls',
    ]);
    expect({
      terms: screen.getAllByRole('button', { name: 'Name variants' }),
      heading: screen.getByRole('heading', { level: 2, name: 'Name variants' }).textContent,
    }).toStrictEqual({
      terms: [within(notice).getByRole('button', { name: 'Name variants' })],
      heading: 'Name variants',
    });
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Ansel Varga Jr');
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[CL-IHM-18] [CL-JOU-20] [IHM-56] writes a current version without team or variant, with his birthday, for a player shown without team', async () => {
    const user = userEvent.setup();
    const current = {
      displayName: 'Ansel Varga',
      variants: [],
      birthday: { month: 3, day: 14 },
      teamId: null,
    };
    const action = vi.fn<IdentityAction>().mockResolvedValue({ ...OPENED, current });
    renderForm(action, { ...IDENTITY, shown: { ...IDENTITY.shown, teamId: null } });

    expect(screen.getByRole('combobox', { name: 'Current team' })).toHaveValue('');
    await submitted(user, action);

    const notice = await screen.findByRole('alert');
    expect(
      within(notice)
        .getAllByRole('definition')
        .map((item) => item.textContent),
    ).toStrictEqual(['Ansel Varga', 'No spelling variant or nickname', '14 March', 'Without team']);
  });

  it('[JOU-09] [CA-JOU-06] says that a save sharing his names was made, in a region there before it, and names each shared name and the other player who has it', async () => {
    const user = userEvent.setup();
    const sharedNames = [
      { text: 'The Anchor', displayName: 'Dario Castell', page: paths.player(OTHER) },
    ];
    const action = vi.fn<IdentityAction>().mockResolvedValue({ ...OPENED, saved: { sharedNames } });
    const { container } = renderForm(action);
    // Screen readers announce a change of a region that was already there (`Notice`).
    const [resultRegion] = screen.getAllByRole('status');
    expect(resultRegion?.textContent).toBe('');

    await submitted(user, action);

    await waitFor(() => {
      expect(resultRegion).toHaveTextContent('Identity saved.');
    });
    expect(
      screen.getByText('Some of his names are also names of other followed players.'),
    ).toBeVisible();
    expect([
      screen.getAllByRole('listitem').map((item) => item.textContent),
      screen.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')]),
      screen.queryByRole('button', { name: SAVE }),
    ]).toStrictEqual([
      ['The AnchorShared with Dario Castell'],
      [
        ['Shared with Dario Castell', `/players/${OTHER}`],
        ['Open the player page', `/players/${PLAYER}`],
      ],
      null,
    ]);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[JOU-12] [CL-IHM-18] opened again by a link, starts from the stored identity and saves from its version', async () => {
    const user = userEvent.setup();
    const action = vi.fn<IdentityAction>().mockResolvedValue(OPENED);
    const { rerender } = render(<KeptForm action={action} />);
    await user.type(screen.getByRole('textbox', { name: 'Name' }), ' Jr');

    rerender(<KeptForm action={action} mode="hidden" />);
    visit(SECOND_VISIT);
    rerender(<KeptForm action={action} identity={RENAMED} />);

    expect(shownFields()).toStrictEqual(RENAMED_FIELDS);
    const { previous } = await submitted(user, action);
    expect(previous).toStrictEqual({ playerId: PLAYER, shown: RENAMED.shown });
  });

  it('[CL-IHM-18] keeps the owner’s input, and the version it was made from, when the screen is refreshed or left and opened again by Back', async () => {
    const user = userEvent.setup();
    const action = vi.fn<IdentityAction>().mockResolvedValue(OPENED);
    const { rerender } = render(<KeptForm action={action} />);
    await user.type(screen.getByRole('textbox', { name: 'Name' }), ' the Third');

    rerender(<KeptForm action={action} identity={RENAMED} />);
    rerender(<KeptForm action={action} identity={RENAMED} mode="hidden" />);
    rerender(<KeptForm action={action} identity={RENAMED} />);

    expect(shownFields()).toStrictEqual([
      'Ansel Varga the Third',
      ['The Anchor', 'Varga'],
      '7',
      '10-26',
    ]);
    const { previous } = await submitted(user, action);
    expect(previous).toStrictEqual(OPENED);
  });

  it('[JOU-12] [JOU-09] keeps the notice of a save that shares his names through a refresh, and shows the stored identity once the owner has left it, by Back too', async () => {
    const user = userEvent.setup();
    const sharedNames = [
      { text: 'The Anchor', displayName: 'Dario Castell', page: paths.player(OTHER) },
    ];
    const action = vi.fn<IdentityAction>().mockResolvedValue({ ...OPENED, saved: { sharedNames } });
    const { rerender } = render(<KeptForm action={action} />);
    await submitted(user, action);
    await screen.findByText('Identity saved.');

    rerender(<KeptForm action={action} identity={RENAMED} />);
    expect(screen.getByText('Identity saved.')).toBeVisible();
    rerender(<KeptForm action={action} identity={RENAMED} mode="hidden" />);
    rerender(<KeptForm action={action} identity={RENAMED} />);

    expect(screen.queryByText('Identity saved.')).not.toBeInTheDocument();
    expect(shownFields()).toStrictEqual(RENAMED_FIELDS);
  });

  it('[IHM-58] offline, says why the save is unavailable, and sends nothing', async () => {
    const action = vi.fn<IdentityAction>();
    const { container } = renderForm(action);

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => {
      globalThis.dispatchEvent(new Event('offline'));
    });

    expect(screen.getByRole('button', { name: SAVE })).toBeDisabled();
    expect(screen.getByText(OFFLINE_REASON)).toBeVisible();
    expect(action).not.toHaveBeenCalled();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
