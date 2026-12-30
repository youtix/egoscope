import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SupplementsList } from './supplements-list';

import type { SupplementLine } from './schema';
import type { AllAcceptanceAnswer, ServedSupplement } from './supplement-accept-all-actions';
import type { AcceptanceState } from './supplement-actions';

const { accept, acceptAll } = vi.hoisted(() => ({
  acceptAll: vi.fn<(typeId: unknown) => Promise<AllAcceptanceAnswer>>(),
  accept: vi.fn<(typeId: unknown, playerId: unknown) => Promise<AcceptanceState>>(),
}));
vi.mock(import('./supplement-actions'), () => ({ acceptProposedSupplement: accept }));
vi.mock(import('./supplement-accept-all-actions'), () => ({
  acceptAllProposedSupplements: acceptAll,
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const TYPE_ID = 'practice-walkout';
const ACCEPT = 'Accept the supplement';
const ACCEPT_ALL = 'Accept all the supplements';
const LEFT_OUT =
  'The first NBA game of the players left comes after today, so there is nothing to research for them yet.';
const INCOMPLETE = 'Incomplete profile';
const NOT_COVERED = 'Type not covered by the backtest';
const CREATED = 'Supplement accepted: the supplementary request is ready to do.';
const UPDATE = 'Open his request to do and update it: the update adds this type.';
const WAITS = 'Available once the current request is imported or canceled.';
const REQUEST = { href: '/backtests/12', reference: 'REQ-2026-0012' } as const;

const LINES: readonly SupplementLine[] = [
  {
    playerId: 'a',
    player: 'Abel Quinto',
    playerPage: '/players/a',
    offer: { action: 'create' },
    warning: 'incomplete_profile',
  },
  {
    playerId: 'b',
    player: 'Dario Penn',
    playerPage: '/players/b',
    offer: {
      action: 'update',
      request: { href: '/backtests/7', reference: 'REQ-2026-0007' },
    },
    warning: 'type_not_covered',
  },
  {
    playerId: 'c',
    player: 'Nico Ferrand',
    playerPage: '/players/c',
    offer: { action: 'wait', request: { href: '/backtests/9', reference: 'REQ-2026-0009' } },
    warning: 'incomplete_profile',
  },
  {
    playerId: 'd',
    player: 'Zeke Marlow',
    playerPage: '/players/d',
    offer: { action: 'create' },
    warning: null,
  },
];

/** The line of the player named `name`. */
function lineOf(name: string): HTMLElement {
  const line = screen.getAllByRole('listitem').find((item) => item.textContent.startsWith(name));
  return line ?? expect.unreachable(`No line of ${name}.`);
}

const buttonOf = (name: string) => within(lineOf(name)).getByRole('button', { name: ACCEPT });

const controlForAll = () => screen.queryByRole('button', { name: ACCEPT_ALL });

/** Three players with a supplement to create, then one whose request to do is waited for. */
const CREATIONS: readonly SupplementLine[] = [
  ...['Abel Quinto', 'Dario Penn', 'Zeke Marlow'].map((player) => ({
    playerId: player,
    player,
    playerPage: `/players/${player}` as const,
    offer: { action: 'create' } as const,
    warning: null,
  })),
  {
    playerId: 'Nico Ferrand',
    player: 'Nico Ferrand',
    playerPage: '/players/Nico Ferrand',
    offer: { action: 'wait', request: { href: '/backtests/9', reference: 'REQ-2026-0009' } },
    warning: null,
  },
];

/** What an acceptance for all gave `playerId`: `action`, with the request of the number `id`. */
const served = (
  playerId: string,
  action: ServedSupplement['action'],
  id: number,
): ServedSupplement => ({
  playerId,
  action,
  request: { href: `/backtests/${String(id)}`, reference: `REQ-2026-00${String(id)}` },
});

/** The text of each line, in order. */
const lineTexts = () => screen.getAllByRole('listitem').map((line) => line.textContent);

async function noViolations(container: HTMLElement): Promise<void> {
  await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
}

describe('SupplementsList', () => {
  beforeEach(() => {
    accept.mockReset();
    acceptAll.mockReset();
  });

  it('[BKT-05] [SEN-46] [CL-BKT-26] [CL-IHM-31] shows what each line offers, with its warning', async () => {
    const { container } = render(<SupplementsList typeId={TYPE_ID} lines={LINES} />);

    expect(screen.getAllByRole('listitem').map((line) => line.textContent)).toStrictEqual([
      `Abel Quinto${ACCEPT}${INCOMPLETE}`,
      `Dario PennREQ-2026-0007 ${UPDATE}${NOT_COVERED}`,
      `Nico FerrandREQ-2026-0009 ${WAITS}${INCOMPLETE}`,
      `Zeke Marlow${ACCEPT}`,
    ]);
    expect(
      screen.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')]),
    ).toStrictEqual([
      ['Abel Quinto', '/players/a'],
      ['Dario Penn', '/players/b'],
      ['REQ-2026-0007', '/backtests/7'],
      ['Nico Ferrand', '/players/c'],
      ['REQ-2026-0009', '/backtests/9'],
      ['Zeke Marlow', '/players/d'],
    ]);
    expect(
      screen.getByText(
        'The imported backtest of these players does not cover this type as its sheet now defines it: each line says how to research it.',
      ),
    ).toBeVisible();
    await noViolations(container);
  });

  it("[IHM-17] links the name of each player to that player's page, before and after an acceptance for all", async () => {
    acceptAll.mockResolvedValue({
      status: 'answered',
      served: [
        served('Abel Quinto', 'created', 21),
        served('Dario Penn', 'wait', 22),
        served('Zeke Marlow', 'update', 23),
      ],
      playersLeft: [],
    });
    render(<SupplementsList typeId={TYPE_ID} lines={CREATIONS} />);
    const playerLinks = () =>
      screen
        .getAllByRole('link', { name: /^(?!REQ-)/u })
        .map((link) => [link.textContent, link.getAttribute('href')]);
    const pages = [
      ['Abel Quinto', '/players/Abel Quinto'],
      ['Dario Penn', '/players/Dario Penn'],
      ['Zeke Marlow', '/players/Zeke Marlow'],
      ['Nico Ferrand', '/players/Nico Ferrand'],
    ];
    expect(playerLinks()).toStrictEqual(pages);

    await userEvent.setup().click(screen.getByRole('button', { name: ACCEPT_ALL }));

    await waitFor(() => {
      expect(screen.getAllByRole('link', { name: /^REQ-/u })).toHaveLength(4);
    });
    expect(playerLinks()).toStrictEqual(pages);
  });

  it('[IHM-15] opens the definition of a supplementary request at its heading', () => {
    render(<SupplementsList typeId={TYPE_ID} lines={LINES} />);

    const heading = screen.getByRole('heading', { level: 2 });
    expect(within(heading).getByRole('button', { name: 'Supplementary requests' })).toBeVisible();
  });

  it('[TAX-24] shows nothing without a line', () => {
    const { container } = render(<SupplementsList typeId={TYPE_ID} lines={[]} />);

    expect(container).toBeEmptyDOMElement();
  });

  it.each([
    ['created', CREATED],
    ['update', UPDATE],
    ['wait', WAITS],
  ] as const)(
    '[BKT-05] [CL-BKT-26] shows an acceptance answered "%s" with the link to its request in place of the button',
    async (action, text) => {
      accept.mockResolvedValue({ status: 'answered', action, request: REQUEST });
      const { container } = render(<SupplementsList typeId={TYPE_ID} lines={LINES} />);

      await userEvent.setup().click(buttonOf('Abel Quinto'));

      const line = within(lineOf('Abel Quinto'));
      expect(await line.findByText(text)).toBeVisible();
      expect(line.getByRole('link', { name: REQUEST.reference })).toHaveAttribute(
        'href',
        REQUEST.href,
      );
      expect(line.queryByRole('button')).not.toBeInTheDocument();
      expect(accept.mock.calls).toStrictEqual([[TYPE_ID, 'a']]);
      await noViolations(container);
    },
  );

  it('[BKT-05] goes on from the line accepted with the keyboard, and leaves the other line', async () => {
    const user = userEvent.setup();
    accept.mockResolvedValue({ status: 'answered', action: 'created', request: REQUEST });
    render(<SupplementsList typeId={TYPE_ID} lines={LINES} />);

    await user.click(buttonOf('Abel Quinto'));
    const link = await screen.findByRole('link', { name: REQUEST.reference });
    // The button that had the focus is gone: the answer takes it, not the page.
    await waitFor(() => {
      expect(document.body).not.toHaveFocus();
    });
    await user.tab();

    expect(link).toHaveFocus();
    expect(buttonOf('Zeke Marlow')).toBeEnabled();
  });

  it('[BKT-05] shows a refusal in its own line, which keeps its button, and leaves the other line', async () => {
    const message = 'This player is no longer followed. Open the players list to choose another.';
    accept.mockResolvedValue({ status: 'refused', message });
    const { container } = render(<SupplementsList typeId={TYPE_ID} lines={LINES} />);

    await userEvent.setup().click(buttonOf('Zeke Marlow'));

    const summary = await within(lineOf('Zeke Marlow')).findByRole('alert', {
      name: 'The supplement was not accepted',
    });
    expect(within(summary).getByText(message)).toBeVisible();
    expect(buttonOf('Zeke Marlow')).toBeEnabled();
    expect(accept.mock.calls).toStrictEqual([[TYPE_ID, 'd']]);
    expect(lineOf('Abel Quinto')).toHaveTextContent(`Abel Quinto${ACCEPT}${INCOMPLETE}`);
    await noViolations(container);
  });

  it('[IHM-58] makes the acceptance unavailable offline, and says why', async () => {
    const { container } = render(<SupplementsList typeId={TYPE_ID} lines={LINES} />);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => {
      globalThis.dispatchEvent(new Event('offline'));
    });

    for (const button of [
      buttonOf('Abel Quinto'),
      screen.getByRole('button', { name: ACCEPT_ALL }),
    ]) {
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription(
        'Unavailable offline: connect to the internet to do this.',
      );
    }
    await noViolations(container);
  });

  it.each([
    ['none', CREATIONS.slice(3), 0],
    ['one', CREATIONS.slice(2), 0],
    ['two', CREATIONS.slice(1), 1],
  ])(
    '[BKT-05] offers to accept all the supplements from two to create on: %s',
    (_case, lines, controls) => {
      render(<SupplementsList typeId={TYPE_ID} lines={lines} />);

      expect(screen.queryAllByRole('button', { name: ACCEPT_ALL })).toHaveLength(controls);
    },
  );

  it('[BKT-05] [CL-BKT-26] shows the request of each line served, without a button, and takes the control away', async () => {
    acceptAll.mockResolvedValue({
      status: 'answered',
      served: [
        served('Abel Quinto', 'created', 21),
        served('Dario Penn', 'wait', 22),
        served('Zeke Marlow', 'update', 23),
        served('Nico Ferrand', 'update', 24),
      ],
      playersLeft: [],
    });
    const { container } = render(<SupplementsList typeId={TYPE_ID} lines={CREATIONS} />);

    await userEvent.setup().click(screen.getByRole('button', { name: ACCEPT_ALL }));

    await waitFor(() => {
      expect(lineTexts()).toStrictEqual([
        `Abel QuintoREQ-2026-0021 ${WAITS}`,
        `Dario PennREQ-2026-0022 ${WAITS}`,
        `Zeke MarlowREQ-2026-0023 ${UPDATE}`,
        `Nico FerrandREQ-2026-0024 ${UPDATE}`,
      ]);
    });
    const requestLinks = screen.getAllByRole('link', { name: /^REQ-/u });
    expect(requestLinks.map((link) => link.getAttribute('href'))).toStrictEqual([
      '/backtests/21',
      '/backtests/22',
      '/backtests/23',
      '/backtests/24',
    ]);
    expect(controlForAll()).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: ACCEPT })).not.toBeInTheDocument();
    expect(acceptAll.mock.calls).toStrictEqual([[TYPE_ID]]);
    await noViolations(container);
  });

  it('[BKT-05] counts a line accepted from its button no more, and leaves it its own answer when the others are served', async () => {
    const user = userEvent.setup();
    accept.mockResolvedValue({ status: 'answered', action: 'created', request: REQUEST });
    acceptAll.mockResolvedValue({
      status: 'answered',
      served: [served('Abel Quinto', 'wait', 12), served('Dario Penn', 'created', 22)],
      playersLeft: ['Zeke Marlow'],
    });
    render(<SupplementsList typeId={TYPE_ID} lines={CREATIONS} />);

    await user.click(buttonOf('Abel Quinto'));
    expect(await within(lineOf('Abel Quinto')).findByText(CREATED)).toBeVisible();
    expect(controlForAll()).toBeVisible();
    await user.click(screen.getByRole('button', { name: ACCEPT_ALL }));

    await waitFor(() => {
      expect(lineTexts()).toStrictEqual([
        `Abel Quinto${CREATED}REQ-2026-0012`,
        `Dario PennREQ-2026-0022 ${WAITS}`,
        `Zeke Marlow${ACCEPT}`,
        `Nico FerrandREQ-2026-0009 ${WAITS}`,
      ]);
    });
    // A single player left is not explained: the button of that line answers.
    expect(controlForAll()).not.toBeInTheDocument();
    expect(screen.queryByText(LEFT_OUT)).not.toBeInTheDocument();
  });

  it('[BKT-05] takes the control away once a line accepted from its button leaves one to create', async () => {
    accept.mockResolvedValue({ status: 'answered', action: 'created', request: REQUEST });
    render(<SupplementsList typeId={TYPE_ID} lines={CREATIONS.slice(1)} />);
    expect(controlForAll()).toBeVisible();

    await userEvent.setup().click(buttonOf('Dario Penn'));

    await waitFor(() => {
      expect(controlForAll()).not.toBeInTheDocument();
    });
    expect(buttonOf('Zeke Marlow')).toBeEnabled();
  });

  it.each([
    ['says why players are left when it names each', ['Dario Penn', 'Zeke Marlow'], 1],
    ['gives no reason when a line is left for another cause', ['Dario Penn'], 0],
  ])('[BKT-05] [CL-BKT-10] %s', async (_case, playersLeft, reasons) => {
    acceptAll.mockResolvedValue({
      status: 'answered',
      served: [served('Abel Quinto', 'created', 21)],
      playersLeft,
    });
    const { container } = render(<SupplementsList typeId={TYPE_ID} lines={CREATIONS} />);
    expect(screen.queryByText(LEFT_OUT)).not.toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole('button', { name: ACCEPT_ALL }));

    expect(await screen.findByRole('link', { name: 'REQ-2026-0021' })).toBeVisible();
    expect(screen.queryAllByText(LEFT_OUT)).toHaveLength(reasons);
    expect(controlForAll()).toBeEnabled();
    expect(buttonOf('Dario Penn')).toBeEnabled();
    await noViolations(container);
  });

  it('[BKT-05] shows why an acceptance for all was refused, and keeps the request of each line served before', async () => {
    const user = userEvent.setup();
    const message =
      'These supplements are no longer proposed. Reload the page to see what is proposed now.';
    acceptAll
      .mockResolvedValueOnce({
        status: 'answered',
        served: [served('Abel Quinto', 'created', 21)],
        playersLeft: ['Dario Penn', 'Zeke Marlow'],
      })
      .mockResolvedValueOnce({ status: 'refused', message });
    const { container } = render(<SupplementsList typeId={TYPE_ID} lines={CREATIONS} />);
    await user.click(screen.getByRole('button', { name: ACCEPT_ALL }));
    await screen.findByText(LEFT_OUT);

    await user.click(screen.getByRole('button', { name: ACCEPT_ALL }));

    const summary = await screen.findByRole('alert', { name: 'No supplement was accepted' });
    expect(within(summary).getByText(message)).toBeVisible();
    expect(screen.queryByText(LEFT_OUT)).not.toBeInTheDocument();
    expect(lineOf('Abel Quinto')).toHaveTextContent(`Abel QuintoREQ-2026-0021 ${WAITS}`);
    await noViolations(container);
  });
});
