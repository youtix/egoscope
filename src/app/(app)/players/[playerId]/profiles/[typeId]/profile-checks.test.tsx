import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { assertNoBettingWords } from '@/lib/wording';

import { ProfileChecks } from './profile-checks';

import type { CalculationValues } from '@/lib/sensitivity';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const DEPENDS = 'Verdict depends on manual exclusions';

// The control mean gap of nine cases, the seven valid ones and two excluded whose gap is
// known: +0.52, from −0.04 to +1.08, which would give a probable increase.
const CONTROL: CalculationValues['control'] = {
  caseCount: 9,
  meanGap: 0.52,
  rangeLow: -0.04,
  rangeHigh: 1.08,
  verdict: { level: 'probable', direction: 'increase' },
};

/** The texts that the fact of the control mean gap shows of `texts`, in their order. */
function controlShows(texts: readonly string[]): readonly boolean[] {
  const control = within(screen.getByRole('definition'));
  return texts.map((text) => control.queryAllByText(text, { exact: true }).length > 0);
}

/** Expects the checks as they show to break no WCAG 2.2 A or AA rule and to hold no betting word (IHM-50, SEN-42). */
async function expectSoundChecks(): Promise<void> {
  const results = await axe.run(document.body, WCAG_22_AA);
  expect(results.violations).toStrictEqual([]);
  expect(() => {
    assertNoBettingWords(document.body.textContent);
  }).not.toThrow();
}

describe('ProfileChecks', () => {
  it('[SEN-27] [SEN-38] [IHM-50] shows the control mean gap with its range and its cases under "Including excluded cases"', async () => {
    render(
      <ProfileChecks
        values={{ control: CONTROL, dependsOnManualExclusions: false }}
        isRangeShownBefore={false}
      />,
    );

    expect(screen.getByRole('heading', { level: 2, name: 'Checks' })).toBeVisible();
    expect(screen.getByRole('term')).toHaveTextContent('Including excluded cases');
    expect(controlShows(['+0.52', 'from −0.04 to +1.08', '9 cases with a gap'])).toStrictEqual([
      true,
      true,
      true,
    ]);
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toStrictEqual([
      'Range',
    ]);
    await expectSoundChecks();
  });

  it.each<
    Readonly<{ name: string; verdict: CalculationValues['control']['verdict']; says: string }>
  >([
    { name: 'a probable increase', verdict: CONTROL.verdict, says: 'probable, increase' },
    {
      name: 'a possible decrease',
      verdict: { level: 'possible', direction: 'decrease' },
      says: 'possible, decrease',
    },
    {
      name: 'no direction',
      verdict: { level: 'inconclusive', direction: null },
      says: 'inconclusive',
    },
  ])(
    '[SEN-27] [CL-SEN-32] says what the verdict of a control with $name would be, after its gap, its range and its cases',
    async ({ verdict, says }) => {
      render(
        <ProfileChecks
          values={{ control: { ...CONTROL, verdict }, dependsOnManualExclusions: false }}
          isRangeShownBefore
        />,
      );

      expect(screen.getByRole('definition')).toHaveTextContent(
        new RegExp(
          String.raw`^\+0\.52Rangefrom −0\.04 to \+1\.089 cases with a gapThe verdict would be ${says}\.$`,
          'u',
        ),
      );
      await expectSoundChecks();
    },
  );

  it('[SEN-38] [IHM-45] [CL-SEN-32] shows neither the label of a verdict nor a profile confidence for a control that would give one', () => {
    render(
      <ProfileChecks
        values={{ control: CONTROL, dependsOnManualExclusions: false }}
        isRangeShownBefore
      />,
    );

    expect(screen.queryAllByText(/^(Verdict|Profile confidence|Low|Medium|High)$/u)).toStrictEqual(
      [],
    );
  });

  it('[SEN-27] [CA-SEN-16] [H-SEN-12] warns of a verdict that depends on manual exclusions, and writes the label of the range shown before as plain text', async () => {
    render(
      <ProfileChecks
        values={{ control: CONTROL, dependsOnManualExclusions: true }}
        isRangeShownBefore
      />,
    );

    expect(screen.getByText(DEPENDS)).toBeVisible();
    expect(screen.queryAllByRole('button')).toStrictEqual([]);
    expect(controlShows(['Range'])).toStrictEqual([true]);
    await expectSoundChecks();
  });

  it('[SEN-27] [CA-SEN-16] gives no such warning while the verdict does not depend on manual exclusions', () => {
    render(
      <ProfileChecks
        values={{ control: CONTROL, dependsOnManualExclusions: false }}
        isRangeShownBefore
      />,
    );

    expect(screen.queryByText(DEPENDS)).not.toBeInTheDocument();
  });

  it('[SEN-27] [CL-SEN-15] [CL-SEN-32] gives the cases of a control without a gap and the verdict it would give, without a mean or a range', async () => {
    const control: CalculationValues['control'] = {
      caseCount: 0,
      meanGap: null,
      rangeLow: null,
      rangeHigh: null,
      verdict: { level: 'inconclusive', direction: null },
    };
    render(
      <ProfileChecks values={{ control, dependsOnManualExclusions: false }} isRangeShownBefore />,
    );

    expect(screen.getByRole('definition')).toHaveTextContent(
      /^0 cases with a gapThe verdict would be inconclusive\.$/u,
    );
    await expectSoundChecks();
  });
});
