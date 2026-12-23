import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';
import { assertNoBettingWords, definition } from '@/lib/wording';

import { TableHeader } from './table-header';

import type { CalculationChange } from '@/lib/params';
import type { RenderResult } from '@testing-library/react';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const ZONE = 'Europe/Paris';
// Wednesday 11 November 2026 at 23:30 UTC, the next day in Paris.
const CHANGED_AT = toEpochMs(Date.UTC(2026, 10, 11, 23, 30));
const CHANGE_DATE = 'Thursday 12 November 2026, 00:30 Paris time';
const WITHDRAWN_EVENTS = 1234;

function renderHeader(change: CalculationChange | null): RenderResult {
  return render(
    <TableHeader
      withdrawnEventCount={WITHDRAWN_EVENTS}
      lastCalculationChange={change}
      zone={ZONE}
    />,
  );
}

/** The value that the header gives `term`. */
function valueOf(term: string): HTMLElement {
  const index = screen.getAllByRole('term').findIndex((item) => item.textContent === term);
  const value = screen.getAllByRole('definition')[index];
  if (value === undefined) {
    throw new Error(`The header has no value for ${term}.`);
  }
  return value;
}

describe('TableHeader', () => {
  it('[DSN-29] [IHM-35] [CL-DSN-04] heads the table with the number of withdrawn events and what it counts, before anything else, and with nothing more of them', () => {
    renderHeader(null);

    expect(screen.getAllByRole('term').map((term) => term.textContent)).toStrictEqual([
      'Withdrawn events',
      'Last parameter change',
    ]);
    expect(valueOf('Withdrawn events')).toHaveTextContent(
      /^1,234Events withdrawn or declined for sensitivity, deleted players' events included; one fact can count more than once\.$/u,
    );
  });

  it('[IHM-35] [IHM-51] [CL-SUI-04] [CL-IHM-12] writes the date of the last parameter change in the zone of the owner, linked to its journal entry', () => {
    renderHeader({ changedAt: CHANGED_AT, journalEntryId: 57 });

    const link = within(valueOf('Last parameter change')).getByRole('link', { name: CHANGE_DATE });
    expect(link).toHaveAttribute('href', '/journal?entry=57');
  });

  it('[IHM-51] writes the date alone once its journal entry is gone', () => {
    renderHeader({ changedAt: CHANGED_AT, journalEntryId: null });

    expect(valueOf('Last parameter change')).toHaveTextContent(new RegExp(`^${CHANGE_DATE}$`, 'u'));
    expect(screen.queryByRole('link', { name: CHANGE_DATE })).not.toBeInTheDocument();
  });

  it('[IHM-51] says that no parameter has changed while none has', () => {
    renderHeader(null);

    expect(valueOf('Last parameter change')).toHaveTextContent(/^No change yet$/u);
  });

  it('[SUI-28] always shows the three reading rules', () => {
    renderHeader(null);

    const rules = screen.getByRole('region', { name: 'How to read this table' });
    expect(within(rules).getByRole('heading', { level: 2 })).toBeVisible();
    expect(
      within(rules)
        .getAllByRole('listitem')
        .map((rule) => rule.textContent),
    ).toStrictEqual([
      'Even if the effect is real, the gap of tracked cases will usually be smaller than the announced gap, because the profiles kept are partly those chance favored.',
      'With many rows, some will look confirmed by chance.',
      'The overall row is the first to gather enough cases to say anything.',
    ]);
    expect(within(rules).queryByRole('button')).not.toBeInTheDocument();
  });

  it('[IHM-50] carries the short notice with its link to Method and limits', () => {
    renderHeader(null);

    expect(
      screen.getByText('A measure of the past, an unproven hypothesis, no betting recommendation', {
        exact: false,
      }),
    ).toBeVisible();
    expect(screen.getByRole('link', { name: 'Method and limits' })).toHaveAttribute(
      'href',
      '/method',
    );
  });

  it('[IHM-15] [CL-IHM-26] titles the screen with the term of the validation table, which opens its definition', () => {
    renderHeader(null);

    const title = screen.getByRole('heading', { level: 1, name: 'Validation table' });
    expect(within(title).getByRole('button', { name: 'Validation table' })).toHaveAttribute(
      'popovertarget',
      screen.getByText(definition('validationTable').text).id,
    );
  });

  it.each([
    { state: 'with a change', change: { changedAt: CHANGED_AT, journalEntryId: 57 } },
    { state: 'without a change', change: null },
  ])(
    '[IHM-35] [IHM-50] passes the WCAG 2.2 AA rules and holds no betting word, $state',
    async ({ change }) => {
      const { container } = renderHeader(change);

      await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
      expect(() => {
        assertNoBettingWords(container.textContent);
      }).not.toThrow();
    },
  );
});
