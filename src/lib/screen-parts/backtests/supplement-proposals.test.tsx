import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { paths } from '@/lib/navigation';
import { Button, EmptyState, GlossaryTerm, Notice } from '@/lib/ui';

import { SupplementProposals } from './supplement-proposals';

import type { SupplementProposalLine } from './supplement-proposals';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const HEADING = 'Supplementary requests';
const INTRO = 'These players have an imported backtest that lacks this type.';
const UPDATE = 'Open his request to do and update it: the update adds this type.';
const WAITS = 'Available once the current request is imported or canceled.';
const ACCEPT = 'Accept the supplement';
const ACCEPT_ALL = 'Accept all the supplements';
const NOTE = 'His coverage of this type ends before his last season.';

/** The three lines of CL-BKT-26: a creation to accept with a note, an update, a wait. */
function lines(accept: () => void): readonly SupplementProposalLine[] {
  return [
    {
      playerId: 'a',
      player: 'Zeke Marlow',
      playerPage: paths.player('a'),
      offer: { action: 'create', accept: <Button label={ACCEPT} onClick={accept} /> },
      note: <Notice tone="warning" message={NOTE} />,
    },
    {
      playerId: 'b',
      player: 'Abel Quinto',
      playerPage: paths.player('b'),
      offer: {
        action: 'update',
        request: { href: paths.request(7), reference: 'REQ-2026-0007' },
        text: UPDATE,
      },
    },
    {
      playerId: 'c',
      player: 'Nico Ferrand',
      playerPage: paths.player('c'),
      offer: {
        action: 'wait',
        request: { href: paths.request(9), reference: 'REQ-2026-0009' },
        text: WAITS,
      },
    },
  ];
}

/** The three lines under a heading that opens the definition of a supplementary request. */
function renderLines(accept: () => void) {
  return render(
    <SupplementProposals
      heading={<GlossaryTerm term="supplementaryRequest" label={HEADING} />}
      intro={INTRO}
      empty={<EmptyState title="None" reason="Nothing lacks this type." />}
      lines={lines(accept)}
    />,
  );
}

describe('SupplementProposals', () => {
  it('[TAX-20] [CL-BKT-26] [CL-IHM-31] gives each player his line: the control of a creation, the request to update or to wait for, and the note of its line only', async () => {
    const { container } = renderLines(vi.fn());

    const items = within(screen.getByRole('list')).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toStrictEqual([
      `Zeke Marlow${ACCEPT}${NOTE}`,
      `Abel QuintoREQ-2026-0007 ${UPDATE}`,
      `Nico FerrandREQ-2026-0009 ${WAITS}`,
    ]);
    expect(
      items.map(
        (item) =>
          within(item).queryByRole('link', { name: /^REQ-/u })?.getAttribute('href') ?? null,
      ),
    ).toStrictEqual([null, '/backtests/7', '/backtests/9']);
    expect(items.map((item) => within(item).queryAllByRole('button').length)).toStrictEqual([
      1, 0, 0,
    ]);
    expect(screen.queryByText('Nothing lacks this type.')).not.toBeInTheDocument();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it("[IHM-17] links the name of each player to that player's page, whatever the line offers", () => {
    renderLines(vi.fn());

    expect(
      lines(vi.fn()).map(({ player }) =>
        screen.getByRole('link', { name: player }).getAttribute('href'),
      ),
    ).toStrictEqual(['/players/a', '/players/b', '/players/c']);
  });

  it('[IHM-15] [BKT-05] heads the lines with the term that the route passes, then its intro, and hands the control of a creation its click', async () => {
    const accept = vi.fn();
    renderLines(accept);

    const heading = screen.getByRole('heading', { level: 2 });
    expect(within(heading).getByRole('button', { name: HEADING })).toBeVisible();
    expect(screen.getByText(INTRO)).toBeVisible();
    await userEvent.setup().click(screen.getByRole('button', { name: ACCEPT }));
    expect(accept).toHaveBeenCalledOnce();
  });

  it('[BKT-05] shows the control for all that the route passes between the intro and the lines', () => {
    render(
      <SupplementProposals
        heading={HEADING}
        intro={INTRO}
        acceptAll={<Button label={ACCEPT_ALL} />}
        empty={<EmptyState title="None" reason="Nothing lacks this type." />}
        lines={lines(vi.fn())}
      />,
    );

    const control = screen.getByRole('button', { name: ACCEPT_ALL });
    const { DOCUMENT_POSITION_PRECEDING: before, DOCUMENT_POSITION_FOLLOWING: after } = Node;
    expect(control.compareDocumentPosition(screen.getByText(INTRO))).toBe(before);
    expect(control.compareDocumentPosition(screen.getByRole('list'))).toBe(after);
  });

  it('[IHM-56] shows the empty state that the route passes when no supplement is proposed, without the intro nor the control for all', async () => {
    const { container } = render(
      <SupplementProposals
        heading={HEADING}
        intro={INTRO}
        acceptAll={<Button label={ACCEPT_ALL} />}
        empty={
          <EmptyState title="None proposed" reason="Nothing lacks this type." headingLevel="h3" />
        }
        lines={[]}
      />,
    );

    expect(screen.getByRole('heading', { level: 2, name: HEADING })).toBeVisible();
    expect(screen.getByRole('heading', { level: 3, name: 'None proposed' })).toBeVisible();
    expect([
      screen.queryByText(INTRO),
      screen.queryByRole('button', { name: ACCEPT_ALL }),
      screen.queryByRole('list'),
    ]).toStrictEqual([null, null, null]);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
