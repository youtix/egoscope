import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { expectedFalseSignals } from '@/lib/stats-engine';
import { DEFAULT_PARAMS } from '@/lib/testing';

import { ChanceVerdicts } from './chance-verdicts';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

describe('ChanceVerdicts', () => {
  it('[CA-SEN-19] [SEN-41] [CL-SEN-20] writes 50 evaluated pairs and about 2.3 verdicts at least possible and 0.1 probable that chance alone would produce', async () => {
    render(<ChanceVerdicts chance={expectedFalseSignals(50, DEFAULT_PARAMS)} />);

    expect(screen.getByRole('term')).toHaveTextContent(/^Evaluated pairs$/u);
    expect(screen.getByRole('definition')).toHaveTextContent(/^50$/u);
    expect(
      screen.getByText(
        'Verdicts chance alone would produce: about 2.3 at least possible, about 0.1 probable.',
      ),
    ).toBeVisible();
    const results = await axe.run(document.body, WCAG_22_AA);
    expect(results.violations).toStrictEqual([]);
  });

  it('[SEN-41] writes the count of pairs with its separator and no verdict expected without a pair', () => {
    const { unmount } = render(
      <ChanceVerdicts chance={expectedFalseSignals(1204, DEFAULT_PARAMS)} />,
    );
    expect(screen.getByRole('definition')).toHaveTextContent(/^1,204$/u);
    unmount();

    render(<ChanceVerdicts chance={expectedFalseSignals(0, DEFAULT_PARAMS)} />);

    expect(screen.getByRole('definition')).toHaveTextContent(/^0$/u);
    expect(
      screen.getByText(
        'Verdicts chance alone would produce: about 0.0 at least possible, about 0.0 probable.',
      ),
    ).toBeVisible();
  });
});
