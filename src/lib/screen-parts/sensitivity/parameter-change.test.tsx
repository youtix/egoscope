import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { paths } from '@/lib/navigation';
import { toEpochMs } from '@/lib/time';

import { ParameterChange } from './parameter-change';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// Wednesday 18 November 2026 at 01:30 in Paris, 19:30 the day before in New York.
const CHANGED_AT = toEpochMs(Date.UTC(2026, 10, 18, 0, 30));

describe('ParameterChange', () => {
  it('[SEN-37] [IHM-51] [CL-IHM-12] writes the date of the change in full in the owner’s zone, linked to its journal entry', async () => {
    render(
      <ParameterChange
        change={{ changedAt: CHANGED_AT, journalEntryId: 12 }}
        zone="Europe/Paris"
        journalPath={paths.journal}
      />,
    );

    expect(
      screen.getByRole('link', { name: 'Wednesday 18 November 2026, 01:30 Paris time' }),
    ).toHaveAttribute('href', '/journal?entry=12');
    const results = await axe.run(document.body, WCAG_22_AA);
    expect(results.violations).toStrictEqual([]);
  });

  it('[SEN-37] [CL-IHM-12] writes the date alone for a change without a journal entry, in the zone it is given', () => {
    const { container } = render(
      <ParameterChange
        change={{ changedAt: CHANGED_AT, journalEntryId: null }}
        zone="America/New_York"
        journalPath={paths.journal}
      />,
    );

    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(container).toHaveTextContent(/^Tuesday 17 November 2026, 19:30 New York time$/u);
  });
});
