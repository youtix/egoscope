import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { toEpochMs, toIsoDate } from '@/lib/time';

import { RequestItem, SupplementItem } from './todo-list-backtests';

import type { ItemContext } from './todo-list-item';
import type { RequestTodoItem, SupplementTodoItem } from '@/lib/todo';
import type { ReactNode } from 'react';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// The game of 10 November 2026 in the US, at 01:30 on the 11th in Paris, read 5 h 20 before.
const TIP_OFF = toEpochMs(Date.UTC(2026, 10, 11, 0, 30));
// 00:00 US Eastern time on 11 November, the deemed start of a game whose time is to be determined.
const DEEMED_START = toEpochMs(Date.UTC(2026, 10, 11, 5));
const MINUTE = 60_000;
const BEFORE: ItemContext = {
  at: toEpochMs(TIP_OFF - 320 * MINUTE),
  zone: 'Europe/Paris',
  teamNames: new Map(),
};
const PLAYER = { id: 'c0ffee00-0000-4000-8000-000000000001', displayName: 'Dario Castell' };
const REQUEST: RequestTodoItem = {
  ref: { kind: 'request', id: 12 },
  id: 12,
  reference: 'BKT-2026-0012',
  player: PLAYER,
  trigger: 'type_validated',
  requestKind: 'supplement',
  deadline: { kind: 'game', scheduledStartAt: TIP_OFF, isStartTimeTbd: false },
  isDeadlineSoon: true,
  lastCopiedAt: toEpochMs(Date.UTC(2026, 10, 10, 9)),
  outdatedTypes: [
    {
      eventTypeId: 'media-storm',
      name: 'Media storm',
      usedVersionNumber: 1,
      currentVersionNumber: 2,
    },
  ],
};
const UNMARKED: RequestTodoItem = {
  ...REQUEST,
  isDeadlineSoon: false,
  lastCopiedAt: null,
  outdatedTypes: [],
};
const MARKS = ['Deadline soon', 'Prompt copied', 'Prompt uses an earlier sheet version'];
const TYPE_PROPOSAL: SupplementTodoItem = {
  ref: { kind: 'player', id: PLAYER.id },
  player: PLAYER,
  offer: { action: 'create' },
  proposal: 'type',
  eventType: { id: 'public-feud', name: 'Public feud' },
};
const IMPORT_PROPOSAL: SupplementTodoItem = {
  ref: { kind: 'player', id: PLAYER.id },
  player: PLAYER,
  offer: { action: 'update', request: { id: 12, reference: 'BKT-2026-0012' } },
  proposal: 'incomplete_import',
  importId: 4,
  types: [
    {
      eventType: { id: 'media-storm', name: 'Media storm' },
      firstUncoveredOn: toIsoDate('2026-03-03'),
    },
    { eventType: { id: 'public-feud', name: 'Public feud' }, firstUncoveredOn: null },
  ],
};

/** An item rendered as the list holds it. */
function shown(item: ReactNode) {
  return render(
    <ul>
      <li>{item}</li>
    </ul>,
  );
}

/** The facts of the item, term then details. */
const facts = () =>
  screen
    .getAllByRole('term')
    .map((term) => [term.textContent, term.nextElementSibling?.textContent]);

/** The marks of the item that show, among those a request can carry. */
const marksShown = () => MARKS.filter((mark) => screen.queryByText(mark) !== null);

/** The WCAG 2.2 AA violations of `element`. */
async function violations(element: Element): Promise<readonly unknown[]> {
  const results = await axe.run(element, WCAG_22_AA);
  return results.violations;
}

describe('a request to do in the to-do list', () => {
  it('[IHM-20] [BKT-16] shows the player, linked to the request, its trigger and kind, and its deadline in the short form with the time remaining', async () => {
    const { container } = shown(<RequestItem item={REQUEST} context={BEFORE} />);

    expect(screen.getByRole('link', { name: 'Dario Castell' })).toHaveAttribute(
      'href',
      '/backtests/12',
    );
    expect(facts()).toStrictEqual([
      ['Reference', 'BKT-2026-0012'],
      ['Trigger', 'Type validated'],
      ['Kind', 'Supplementary request'],
      ['Deadline', 'Wed 11 Nov 2026, 01:30 — Tuesday evening in the US'],
      ['Time remaining', 'in 5 h 20'],
    ]);
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[IHM-20] [TAX-23] marks a deadline soon, a copied prompt and a prompt that used an earlier sheet version, each only when it holds', () => {
    const view = shown(<RequestItem item={REQUEST} context={BEFORE} />);

    expect(marksShown()).toStrictEqual(MARKS);

    view.rerender(
      <ul>
        <li>
          <RequestItem item={UNMARKED} context={BEFORE} />
        </li>
      </ul>,
    );

    expect(marksShown()).toStrictEqual([]);
    for (const [index, item] of [
      { ...UNMARKED, isDeadlineSoon: true },
      { ...UNMARKED, lastCopiedAt: REQUEST.lastCopiedAt },
      { ...UNMARKED, outdatedTypes: REQUEST.outdatedTypes },
    ].entries()) {
      view.rerender(
        <ul>
          <li>
            <RequestItem item={item} context={BEFORE} />
          </li>
        </ul>,
      );

      expect(marksShown()).toStrictEqual([MARKS[index]]);
    }
  });

  it('[IHM-20] [CL-BKT-23] shows no time remaining once the game has started', () => {
    shown(<RequestItem item={REQUEST} context={{ ...BEFORE, at: TIP_OFF }} />);

    expect(facts().map(([term]) => term)).toStrictEqual([
      'Reference',
      'Trigger',
      'Kind',
      'Deadline',
    ]);
  });

  it('[IHM-20] [CL-BKT-24] [CL-IHM-04] writes a time to be determined as its short date and "time TBD"', () => {
    const deadline = {
      kind: 'game',
      scheduledStartAt: DEEMED_START,
      isStartTimeTbd: true,
    } as const;
    shown(<RequestItem item={{ ...REQUEST, deadline }} context={BEFORE} />);

    expect(facts().slice(3)).toStrictEqual([
      ['Deadline', 'Wed 11 Nov 2026, time TBD'],
      ['Time remaining', 'tomorrow'],
    ]);
  });

  it('[IHM-20] [STA-26] says why no game is scheduled, with no time remaining', () => {
    const deadline = { kind: 'no_game_scheduled', reason: 'team_eliminated' } as const;
    shown(<RequestItem item={{ ...REQUEST, deadline }} context={BEFORE} />);

    expect(facts().slice(3)).toStrictEqual([['Deadline', 'No game scheduled: Team eliminated']]);
  });

  it('[IHM-20] [CL-IHM-04] writes the deadline in the zone of the owner', () => {
    shown(<RequestItem item={REQUEST} context={{ ...BEFORE, zone: 'America/New_York' }} />);

    expect(facts()[3]).toStrictEqual(['Deadline', 'Tue 10 Nov 2026, 19:30']);
  });
});

describe('a proposed supplement in the to-do list', () => {
  it('[IHM-20] [CL-IHM-36] shows the player, linked to his page, the type his backtest lacks, and that accepting creates the supplement', async () => {
    const { container } = shown(<SupplementItem item={TYPE_PROPOSAL} context={BEFORE} />);

    expect(screen.getByRole('link', { name: 'Dario Castell' })).toHaveAttribute(
      'href',
      `/players/${PLAYER.id}`,
    );
    expect(screen.getByRole('listitem')).toHaveTextContent(
      'Dario CastellA type his backtest does not cover: Public feudAccepting it creates a supplementary request.',
    );
    await expect(violations(container)).resolves.toStrictEqual([]);
  });

  it('[IHM-20] [CL-IHM-36] shows the types an import left uncovered, each from its first uncovered day when known, and that accepting updates the request to do', async () => {
    const { container } = shown(<SupplementItem item={IMPORT_PROPOSAL} context={BEFORE} />);

    expect(screen.getByText('Types that an import left uncovered')).toBeVisible();
    expect(
      screen
        .getAllByRole('listitem')
        .map((item) => item.textContent)
        .slice(1),
    ).toStrictEqual(['Media storm, uncovered from Tue 3 Mar 2026', 'Public feud']);
    expect(screen.getByText('Accepting it updates the request BKT-2026-0012.')).toBeVisible();
    expect(screen.queryByText(/does not cover/u)).not.toBeInTheDocument();
    await expect(violations(container)).resolves.toStrictEqual([]);
  });
});
