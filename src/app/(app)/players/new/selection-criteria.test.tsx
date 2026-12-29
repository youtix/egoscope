import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { SelectionCriteria } from './selection-criteria';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const MAXIMUM = 30;

/** The sentence of a full list, with its three ways out (JOU-05). */
const fullList = (max: number) =>
  `The list already has ${String(max)} active players, the maximum: pause or withdraw an active player, or raise the maximum in the settings, knowing that more players use more quota.`;

describe('SelectionCriteria', () => {
  it('[JOU-01] [CA-JOU-01] recalls the criteria with their reasons, and says that ego sensitivity is not one', () => {
    render(<SelectionCriteria activePlayers={0} maximum={MAXIMUM} />);

    expect(screen.getByRole('heading', { level: 2, name: /^Selection criteria$/u })).toBeVisible();
    expect(
      within(screen.getByRole('list'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toStrictEqual([
      'He plays in the NBA.',
      'He is a leading player with large, regular playing time: the effect sought supposes talent, and reduced playing time gives mostly doubtful cases.',
      'The English and French press cover him widely: little exposure gives few events that the press reports and dates.',
    ]);
    expect(
      screen.getByText(
        'Ego sensitivity is not an entry criterion: the backtest is there to reveal it.',
      ),
    ).toBeVisible();
  });

  it.each([
    [0, '0 of 30 active players'],
    [29, '29 of 30 active players'],
  ])(
    '[JOU-04] shows %i active players against the maximum, with no notice below it',
    (activePlayers, count) => {
      render(<SelectionCriteria activePlayers={activePlayers} maximum={MAXIMUM} />);

      expect(screen.getByText(count)).toBeVisible();
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    },
  );

  it.each([
    [30, 30, '30 of 30 active players'],
    // The owner lowered the maximum below the players active already.
    [30, 25, '30 of 25 active players'],
  ])(
    '[JOU-04] [JOU-05] shows the full list and its three ways out with %i active players for a maximum of %i',
    (activePlayers, maximum, count) => {
      render(<SelectionCriteria activePlayers={activePlayers} maximum={maximum} />);

      expect(screen.getByText(count)).toBeVisible();
      expect(screen.getByRole('status')).toHaveTextContent(fullList(maximum));
    },
  );

  it.each([
    [29, 'without the notice'],
    [30, 'with the notice'],
  ])('[IHM-61] passes the WCAG 2.2 AA rules with %i active players, %s', async (activePlayers) => {
    const { container } = render(
      <SelectionCriteria activePlayers={activePlayers} maximum={MAXIMUM} />,
    );

    const audit = await axe.run(container, WCAG_22_AA);
    expect(audit.violations).toStrictEqual([]);
  });
});
