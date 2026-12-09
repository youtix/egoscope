import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';
import { assertNoBettingWords } from '@/lib/wording';

import { ProfileWarnings } from './profile-warnings';

import type { CoverageWarningKind } from '@/lib/backtests';
import type { ProfileNotice, ProfileWarning } from '@/lib/sensitivity';
import type { RenderResult } from '@testing-library/react';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const PARIS = 'Europe/Paris';
// The last complete values, Friday 20 November 2026 at 09:15 in Paris.
const COMPUTED_AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));

type Shown = Readonly<{
  notices?: readonly ProfileNotice[];
  warnings?: readonly ProfileWarning[];
  earlierVersionCaseCount?: number;
  coverageWarning?: CoverageWarningKind | null;
  remainingRefusals?: number;
}>;

/** Renders the notices and warnings of a profile with nothing to say unless told otherwise. */
function renderWarnings({
  notices = [],
  warnings = [],
  earlierVersionCaseCount = 0,
  coverageWarning = null,
  remainingRefusals = 0,
}: Shown = {}): RenderResult {
  return render(
    <ProfileWarnings
      profile={{ notices, warnings, earlierVersionCaseCount, values: { computedAt: COMPUTED_AT } }}
      coverageWarning={coverageWarning}
      remainingRefusals={remainingRefusals}
      zone={PARIS}
    />,
  );
}

/** The text of an element as it shows, without the definitions that its terms open. */
function shownText(element: HTMLElement): string {
  const copy = element.cloneNode(true);
  if (!(copy instanceof HTMLElement)) {
    throw new TypeError('An element copies into an element.');
  }
  for (const definition of copy.querySelectorAll('[popover]')) {
    definition.remove();
  }
  return copy.textContent;
}

/** The texts of the warnings, in their order. */
const warningTexts = (): readonly string[] =>
  screen.queryAllByRole('listitem').map((item) => shownText(item));

/** Expects the warnings as they show to break no WCAG 2.2 A or AA rule and to hold no betting word (IHM-50, SEN-42). */
async function expectSoundWarnings(): Promise<void> {
  const results = await axe.run(document.body, WCAG_22_AA);
  expect(results.violations).toStrictEqual([]);
  expect(() => {
    assertNoBettingWords(document.body.textContent);
  }).not.toThrow();
}

describe('ProfileWarnings', () => {
  it('[SEN-46] [CL-SEN-22] [TAX-25] lists the coverage warning, the warnings of the profile, its cases on an earlier version and the remaining refusals, in that order', async () => {
    renderWarnings({
      coverageWarning: 'type_not_covered',
      warnings: [
        { kind: 'confounder_not_separable', criterion: 'injury_return' },
        { kind: 'all_excluded_for_unusual_stakes' },
      ],
      earlierVersionCaseCount: 3,
      remainingRefusals: 4,
    });

    expect(warningTexts()).toStrictEqual([
      'Type not covered by the backtest',
      'Criterion switched off for this type: Return from injury. The effect cannot be separated from it.',
      'all cases are excluded for unusual stakes',
      'Cases on an earlier version 3',
      'Remaining refusals 4',
    ]);
    expect(screen.getByRole('button', { name: 'Remaining refusals' })).toBeVisible();
    await expectSoundWarnings();
  });

  it('[SEN-46] [BKT-06] [CL-SEN-03] warns of an incomplete profile and writes the mentions of a calendar-derived profile', async () => {
    renderWarnings({
      coverageWarning: 'incomplete_profile',
      warnings: [
        { kind: 'birthday_not_recorded' },
        { kind: 'birthday_counted_from', season: '2019-20' },
        { kind: 'team_history_from', season: '2021-22' },
      ],
    });

    expect(warningTexts()).toStrictEqual([
      'Incomplete profile',
      'birthday not recorded: no birthday events',
      'Birthday games are counted from the 2019-20 season on.',
      'Team history starts with the 2021-22 season.',
    ]);
    await expectSoundWarnings();
  });

  it('[SEN-46] [CL-SEN-22] shows no list while nothing is to be said, no refusal and no case on an earlier version included', () => {
    renderWarnings();

    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    expect(screen.queryByText('Last complete values', { exact: false })).not.toBeInTheDocument();
  });

  it.each([
    ['recalculating', 'Recalculation in progress'],
    ['awaiting_statistics', 'Awaiting statistics'],
  ] as const)(
    '[IHM-48] [SEN-36] [CL-SEN-16] shows the notice %s beside the date of the last complete values',
    async (notice, text) => {
      renderWarnings({ notices: [notice] });

      expect(screen.getByText(text)).toBeVisible();
      expect(
        screen.getByText('Last complete values of Friday 20 November 2026, 09:15 Paris time'),
      ).toBeVisible();
      await expectSoundWarnings();
    },
  );

  it('[SEN-19] marks an archived profile, whose values are complete', async () => {
    renderWarnings({ notices: ['archived', 'below_threshold'] });

    expect(screen.getByText('Archived')).toBeVisible();
    expect(screen.queryByText('Last complete values', { exact: false })).not.toBeInTheDocument();
    await expectSoundWarnings();
  });
});
