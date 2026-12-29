import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';
import { assertNoBettingWords, definition } from '@/lib/wording';

import { TrendFigures } from './trend-summary-figures';

import type { ShownTrend } from './queries';
import type { CalculationValues, TrendDetail } from '@/lib/sensitivity';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const REMINDER = 'The general trend describes all observed players, not any one of them.';
const SHARE = 'Largest share from one player';
const NO_GAPS: CalculationValues['gaps'] = {
  meanGap: null,
  gapDispersion: null,
  retainedDispersion: null,
  expectedNoise: null,
  signalToNoise: null,
  rangeLow: null,
  rangeHigh: null,
};
// Nineteen valid cases of a tally of 26, fourteen of them historical and five tracked, one
// below the case number from which a proportion is a percentage. Every count differs.
const TALLY: CalculationValues['tally'] = {
  eventCount: 28,
  caseCount: 26,
  groupedEventCount: 2,
  awaitingCount: 0,
  validCount: 19,
  excludedCount: 7,
  manuallyExcludedCount: 0,
  notMeasurableCount: 0,
  coOccurringCount: 0,
  provisionalGapCount: 0,
  historicalValidCount: 14,
  trackedValidCount: 5,
  lowResearchConfidenceCount: 0,
  aboveZeroCount: 13,
  belowZeroCount: 6,
};
// A possible increase of medium confidence, of mean +0.31 from +0.03 to +0.59.
const VALUES: CalculationValues = {
  view: 'all_cases',
  tally: TALLY,
  reasons: { awaitingGame: {}, notMeasurable: {}, excluded: {} },
  exits: {},
  gaps: { ...NO_GAPS, meanGap: 0.31, rangeLow: 0.03, rangeHigh: 0.59 },
  verdict: { level: 'possible', direction: 'increase' },
  isFragile: false,
  profileConfidence: 'medium',
  confidenceStepDownReasons: [],
  control: { caseCount: 0, ...NO_GAPS, verdict: { level: 'inconclusive', direction: null } },
  dependsOnManualExclusions: false,
  validCaseThreshold: 5,
  computedAt: toEpochMs(Date.UTC(2026, 10, 20, 8, 15)),
};

/**
 * What the screen shows of the trend of the media storm: eight distinct players, nine valid
 * cases from one of them, none on an earlier version and three incomplete profiles, unless
 * `more`, `trend` or `values` say otherwise.
 */
function shownOf(
  values: Partial<CalculationValues> = {},
  trend: Partial<TrendDetail> = {},
  more: Partial<ShownTrend> = {},
): ShownTrend {
  return {
    trend: {
      id: 90,
      eventTypeId: 'media-storm',
      values: { ...VALUES, ...values },
      distinctPlayerCount: 8,
      topContributorValidCount: 9,
      earlierVersionCaseCount: 0,
      notices: [],
      warnings: [],
      casesWithoutWhichVerdictChanges: [],
      lastCalculationChange: null,
      ...trend,
    },
    playerNames: new Map([['5f0c6a3e-9b1d-4c2a-8e7f-1a2b3c4d5e6f', 'Ansel Varga']]),
    incompleteProfileCount: 3,
    countsBelowCases: 20,
    ...more,
  };
}

/** The label of a fact: its term's button when it opens a definition, its text otherwise. */
const labelOf = (term: HTMLElement): string =>
  within(term).queryByRole('button')?.textContent ?? term.textContent;

/** The facts of the screen, each label with its value, in their order. */
function facts(): readonly (readonly [label: string, value: string | undefined])[] {
  const values = screen.queryAllByRole('definition');
  return screen
    .queryAllByRole('term')
    .map((term, index) => [labelOf(term), values[index]?.textContent]);
}

/** Renders the figures of `shown`, checks them against axe and the banned words, and gives their text. */
async function checkFigures(shown: ShownTrend): Promise<string> {
  const { container } = render(<TrendFigures shown={shown} />);
  assertNoBettingWords(container.textContent);
  await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  return container.textContent;
}

describe('TrendFigures', () => {
  it('[SEN-28] [SEN-29] [IHM-45] shows the verdict with its confidence, the mean gap with its range, and the valid cases beside each and by origin', async () => {
    await checkFigures(shownOf());

    for (const text of ['possible, increase', 'Medium', '+0.31', 'from +0.03 to +0.59']) {
      expect(screen.getByText(text)).toBeVisible();
    }
    expect(screen.getAllByText('19 valid cases')).toHaveLength(2);
    expect(screen.getByText('19 valid cases: 14 historical, 5 tracked')).toBeVisible();
  });

  it('[IHM-46] [CL-IHM-24] still splits the valid cases of a trend by origin when all are historical', async () => {
    const tally = { ...TALLY, historicalValidCount: 19, trackedValidCount: 0 };
    await checkFigures(shownOf({ tally }));

    expect(screen.getByText('19 valid cases: 19 historical')).toBeVisible();
  });

  it('[SEN-28] [SEN-46] [CL-SEN-21] gives the distinct players, the share of the top contributor as counts below the case number in force, and the incomplete profiles', async () => {
    await checkFigures(shownOf());

    expect(facts()).toStrictEqual([
      ['Players', '8'],
      [SHARE, '9 of 19'],
      ['Players with an incomplete profile', '3'],
    ]);
  });

  it('[SEN-28] [CL-SEN-21] writes the share as a percentage once the valid cases reach the case number in force', async () => {
    const tally = { ...TALLY, validCount: 20, historicalValidCount: 15 };
    await checkFigures(shownOf({ tally }));

    expect(facts()).toContainEqual([SHARE, '45%']);
  });

  it('[SEN-28] [CL-SEN-21] takes the case number that the owner set', async () => {
    await checkFigures(shownOf({}, {}, { countsBelowCases: 19 }));

    expect(facts()).toContainEqual([SHARE, '47%']);
  });

  it('[CL-SEN-15] [SEN-28] [SEN-30] shows neither a mean gap, a range nor a share without a valid case, and keeps the verdict and the reminder', async () => {
    const tally = { ...TALLY, validCount: 0, historicalValidCount: 0, trackedValidCount: 0 };
    const values = {
      tally,
      gaps: NO_GAPS,
      verdict: { level: 'inconclusive', direction: null },
      profileConfidence: 'low',
    } as const;
    await checkFigures(shownOf(values, { distinctPlayerCount: 0, topContributorValidCount: 0 }));

    expect(screen.getByText('inconclusive')).toBeVisible();
    expect(screen.getByText('Low')).toBeVisible();
    expect(screen.queryByText(/Mean gap|Range/u)).not.toBeInTheDocument();
    expect(facts()).toStrictEqual([
      ['Players', '0'],
      ['Players with an incomplete profile', '3'],
    ]);
    expect(screen.getByText(REMINDER)).toBeVisible();
  });

  it('[SEN-46] counts the cases on an earlier version while there are some', async () => {
    await checkFigures(shownOf({}, { earlierVersionCaseCount: 1 }));

    expect(facts()).toStrictEqual([
      ['Players', '8'],
      [SHARE, '9 of 19'],
      ['Cases on an earlier version', '1'],
      ['Players with an incomplete profile', '3'],
    ]);
  });

  it('[SEN-46] [CL-SEN-30] writes that no profile is incomplete, and no count for a type whose coverage nothing reads', async () => {
    const { unmount } = render(
      <TrendFigures shown={shownOf({}, {}, { incompleteProfileCount: 0 })} />,
    );
    expect(facts()).toContainEqual(['Players with an incomplete profile', '0']);
    unmount();

    await checkFigures(shownOf({}, {}, { incompleteProfileCount: null }));

    expect(facts().map(([label]) => label)).toStrictEqual(['Players', SHARE]);
  });

  it('[SEN-29] gives the reasons the confidence is lower, a dominant player among them, in the order of the calculation', async () => {
    await checkFigures(
      shownOf({ confidenceStepDownReasons: ['dominant_player', 'fragile_verdict'] }),
    );

    expect(facts()[0]?.[0]).toBe('Why lower');
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toStrictEqual([
      'One player brings most cases',
      'Fragile verdict',
    ]);
  });

  it('[SEN-26] [CL-SEN-14] links each case without which the fragile verdict changes to its sheet, and writes "Fragile" alone when none is named', async () => {
    const { unmount } = render(
      <TrendFigures
        shown={shownOf({ isFragile: true }, { casesWithoutWhichVerdictChanges: [41, 12] })}
      />,
    );
    expect(screen.getByRole('button', { name: 'Fragile' })).toBeVisible();
    expect(
      screen.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')]),
    ).toStrictEqual([
      ['The verdict no longer holds without case 41.', '/cases/41'],
      ['The verdict no longer holds without case 12.', '/cases/12'],
    ]);
    unmount();

    await checkFigures(shownOf({ isFragile: true }));

    expect(screen.getByRole('button', { name: 'Fragile' })).toBeVisible();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('[SEN-28] [SEN-30] orders its figures: the reminder, the verdict, why its confidence is lower, its fragility, the mean gap, the origins, then the players', async () => {
    const text = await checkFigures(
      shownOf(
        { isFragile: true, confidenceStepDownReasons: ['dominant_player'] },
        { casesWithoutWhichVerdictChanges: [41] },
      ),
    );

    const figures = [
      REMINDER,
      'possible, increase',
      'One player brings most cases',
      'The verdict no longer holds without case 41.',
      '+0.31',
      '19 valid cases: 14 historical, 5 tracked',
      SHARE,
    ];
    expect(figures.toSorted((a, b) => text.indexOf(a) - text.indexOf(b))).toStrictEqual(figures);
  });

  it('[SEN-26] says nothing of the fragility of a verdict that is not fragile', async () => {
    await checkFigures(shownOf({}, { casesWithoutWhichVerdictChanges: [41] }));

    expect(screen.queryByText('Fragile')).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it.each([
    ['a trend above its case threshold', shownOf()],
    [
      'a trend below its case threshold',
      shownOf(
        { tally: { ...TALLY, validCount: 2, historicalValidCount: 2, trackedValidCount: 0 } },
        { notices: ['below_threshold'], topContributorValidCount: 1 },
      ),
    ],
    // The coverage of a withdrawn type is not read, so its trend has no count of incomplete profiles.
    [
      'the archived trend of a withdrawn type',
      shownOf({}, { notices: ['archived'] }, { incompleteProfileCount: null }),
    ],
    ['a trend being recalculated', shownOf({}, { notices: ['recalculating'] })],
    ['a trend awaiting statistics', shownOf({}, { notices: ['awaiting_statistics'] })],
  ])(
    "[SEN-30] [SEN-31] accompanies %s with the reminder, ahead of its verdict, and never presents it as a player's verdict",
    async (_state, shown) => {
      const text = await checkFigures(shown);

      expect(screen.getByText(REMINDER)).toBeVisible();
      expect(text.startsWith(REMINDER)).toBe(true);
      expect(screen.getByText('possible, increase')).toBeVisible();
      expect(text).not.toMatch(/this player|Ansel Varga/u);
    },
  );

  it('[IHM-15] [CL-IHM-26] opens the definition of a player from the count of the players', async () => {
    await checkFigures(shownOf());

    expect(screen.getByRole('button', { name: 'Players' })).toBeVisible();
    expect(screen.getByText(definition('followedPlayer').text)).toBeInTheDocument();
  });
});
