import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { ProfileChecks } from './profile-checks';

import type { CalculationValues } from '@/lib/sensitivity';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

// The control mean gap of nine cases, the seven valid ones and two excluded whose gap is
// known: +0.52, from −0.04 to +1.08, a possible increase.
const CONTROL: CalculationValues['control'] = {
  caseCount: 9,
  meanGap: 0.52,
  gapDispersion: 0.8,
  retainedDispersion: 0.85,
  expectedNoise: 0.28,
  signalToNoise: 1.86,
  rangeLow: -0.04,
  rangeHigh: 1.08,
  verdict: { level: 'possible', direction: 'increase' },
};

/** The texts that the fact of the control mean gap shows of `texts`, in their order. */
function controlShows(texts: readonly string[]): readonly boolean[] {
  const control = within(screen.getByRole('definition'));
  return texts.map((text) => control.queryAllByText(text, { exact: true }).length > 0);
}

describe('ProfileChecks', () => {
  it('[SEN-27] [SEN-38] shows the control mean gap with its range, its cases and its verdict under "Including excluded cases"', async () => {
    const { container } = render(
      <ProfileChecks
        values={{ control: CONTROL, dependsOnManualExclusions: false }}
        isRangeShownBefore={false}
        isVerdictShownBefore={false}
      />,
    );
    const results = await axe.run(container, WCAG_22_AA);

    expect(screen.getByRole('heading', { level: 2, name: 'Checks' })).toBeVisible();
    expect(screen.getByRole('term')).toHaveTextContent('Including excluded cases');
    expect(
      controlShows(['+0.52', 'from −0.04 to +1.08', '9 cases with a gap', 'possible, increase']),
    ).toStrictEqual([true, true, true, true]);
    expect(
      ['Range', 'Verdict'].map((name) => screen.queryAllByRole('button', { name }).length),
    ).toStrictEqual([1, 1]);
    expect(results.violations).toStrictEqual([]);
  });

  it('[SEN-27] [H-SEN-12] warns of a verdict that depends on manual exclusions, and writes the labels shown before as plain text', () => {
    render(
      <ProfileChecks
        values={{ control: CONTROL, dependsOnManualExclusions: true }}
        isRangeShownBefore
        isVerdictShownBefore
      />,
    );

    expect(screen.getByText('Verdict depends on manual exclusions')).toBeVisible();
    expect(screen.queryAllByRole('button')).toStrictEqual([]);
    expect(controlShows(['Range', 'Verdict'])).toStrictEqual([true, true]);
  });

  it('[SEN-27] [CL-SEN-15] gives the cases and the verdict of a control without a gap, without a mean or a range', () => {
    const control: CalculationValues['control'] = {
      caseCount: 0,
      meanGap: null,
      gapDispersion: null,
      retainedDispersion: null,
      expectedNoise: null,
      signalToNoise: null,
      rangeLow: null,
      rangeHigh: null,
      verdict: { level: 'inconclusive', direction: null },
    };
    render(
      <ProfileChecks
        values={{ control, dependsOnManualExclusions: false }}
        isRangeShownBefore
        isVerdictShownBefore
      />,
    );

    expect(controlShows(['0 cases with a gap', 'inconclusive', 'Range'])).toStrictEqual([
      true,
      true,
      false,
    ]);
  });
});
