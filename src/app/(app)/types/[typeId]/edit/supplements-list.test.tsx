import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SupplementsList } from './supplements-list';

import type { SupplementLine } from './schema';
import type { AcceptanceState } from './supplement-actions';

const { accept } = vi.hoisted(() => ({
  accept: vi.fn<(typeId: unknown, playerId: unknown) => Promise<AcceptanceState>>(),
}));
vi.mock(import('./supplement-actions'), () => ({ acceptProposedSupplement: accept }));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const TYPE_ID = 'practice-walkout';
const ACCEPT = 'Accept the supplement';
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
    offer: { action: 'create' },
    warning: 'incomplete_profile',
  },
  {
    playerId: 'b',
    player: 'Dario Penn',
    offer: {
      action: 'update',
      request: { href: '/backtests/7', reference: 'REQ-2026-0007' },
    },
    warning: 'type_not_covered',
  },
  {
    playerId: 'c',
    player: 'Nico Ferrand',
    offer: { action: 'wait', request: { href: '/backtests/9', reference: 'REQ-2026-0009' } },
    warning: 'incomplete_profile',
  },
  { playerId: 'd', player: 'Zeke Marlow', offer: { action: 'create' }, warning: null },
];

/** The line of the player named `name`. */
function lineOf(name: string): HTMLElement {
  const line = screen.getAllByRole('listitem').find((item) => item.textContent.startsWith(name));
  return line ?? expect.unreachable(`No line of ${name}.`);
}

const buttonOf = (name: string) => within(lineOf(name)).getByRole('button', { name: ACCEPT });

async function noViolations(container: HTMLElement): Promise<void> {
  await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
}

describe('SupplementsList', () => {
  beforeEach(() => {
    accept.mockReset();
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
      ['REQ-2026-0007', '/backtests/7'],
      ['REQ-2026-0009', '/backtests/9'],
    ]);
    expect(
      screen.getByText(
        'The imported backtest of these players does not cover this type as its sheet now defines it: each line says how to research it.',
      ),
    ).toBeVisible();
    await noViolations(container);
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

    expect(buttonOf('Abel Quinto')).toBeDisabled();
    expect(buttonOf('Abel Quinto')).toHaveAccessibleDescription(
      'Unavailable offline: connect to the internet to do this.',
    );
    await noViolations(container);
  });
});
