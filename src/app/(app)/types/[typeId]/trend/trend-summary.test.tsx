import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { noQueryDatabase } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';
import { assertNoBettingWords, definition } from '@/lib/wording';

import { screenContext, trendScreen } from './queries';
import { TrendSummary, TrendSummaryView } from './trend-summary';

import type { ShownTrend, TrendScreen } from './queries';
import type { CalculationValues, TrendDetail } from '@/lib/sensitivity';
import type { TypeDetail } from '@/lib/taxonomy';

vi.mock(import('./queries'), () => ({
  namesOfPlayers: vi.fn(),
  screenContext: vi.fn(),
  trendScreen: vi.fn(),
  trendZoneStatement: vi.fn(),
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const PARIS = 'Europe/Paris';
const REMINDER = 'The general trend describes all observed players, not any one of them.';
// The connection that the summary passes to its read, which it never queries itself.
const { db: DB } = noQueryDatabase();
// The calculation of the values, Friday 20 November 2026 at 09:15 in Paris; the last change
// of a calculation parameter, Wednesday 18 November 2026 at 01:30 in Paris.
const COMPUTED_AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
const CHANGED_AT = toEpochMs(Date.UTC(2026, 10, 18, 0, 30));

const GAPS: CalculationValues['gaps'] = {
  meanGap: 0.31,
  gapDispersion: 1.12,
  retainedDispersion: 1.12,
  expectedNoise: 0.141,
  signalToNoise: 2.2,
  rangeLow: 0.03,
  rangeHigh: 0.59,
};
// The 63 valid cases of the worked example of 08, beside seven excluded for unusual stakes.
const VALUES: CalculationValues = {
  view: 'all_cases',
  tally: {
    eventCount: 74,
    caseCount: 71,
    groupedEventCount: 3,
    awaitingCount: 0,
    validCount: 63,
    excludedCount: 7,
    manuallyExcludedCount: 0,
    notMeasurableCount: 1,
    coOccurringCount: 0,
    provisionalGapCount: 0,
    historicalValidCount: 61,
    trackedValidCount: 2,
    lowResearchConfidenceCount: 0,
    aboveZeroCount: 40,
    belowZeroCount: 23,
  },
  reasons: {
    awaitingGame: {},
    notMeasurable: Object.fromEntries([['box_score_suspect', 1]]),
    excluded: Object.fromEntries([['unusual_stakes', 7]]),
  },
  exits: { deleted: 4 },
  gaps: GAPS,
  verdict: { level: 'possible', direction: 'increase' },
  isFragile: false,
  profileConfidence: 'medium',
  confidenceStepDownReasons: [],
  control: { caseCount: 0, ...GAPS, verdict: { level: 'inconclusive', direction: null } },
  dependsOnManualExclusions: false,
  validCaseThreshold: 6,
  computedAt: COMPUTED_AT,
};

/** The media storm, a validated research type, unless `overrides` say otherwise. */
function typeOf(overrides: Partial<TypeDetail> = {}): TypeDetail {
  return {
    id: 'media-storm',
    status: 'validated',
    origin: 'scoping',
    createdAt: toEpochMs(Date.UTC(2026, 10, 2, 8)),
    sheet: {
      name: 'Media storm',
      definition: 'Several outlets write about the player at once.',
      inclusionCriteria: 'Three outlets or more within two days.',
      exclusionCriteria: 'A routine game preview.',
      datingRule: 'The day of the third article.',
      knownInAdvance: false,
      genericExample: 'A player leads the national news for two days.',
      documentationDifficulty: 'medium',
      cautionNotes: null,
      isIntimateSubject: false,
      coverageThresholdOutlets: null,
      coverageThresholdDays: null,
    },
    currentVersionNumber: 1,
    calendarDerivation: null,
    switchedOffCriterion: null,
    rejectionReason: null,
    rejectionComment: null,
    withdrawalReasonKind: null,
    withdrawalReason: null,
    noFitReason: null,
    rowVersion: 1,
    mergedInto: null,
    mergedFrom: [],
    splitFrom: null,
    splitInto: [],
    transitions: [],
    occurrenceCount: 0,
    illustrationSources: [],
    ...overrides,
  };
}

/** The screen of the media storm, whose trend holds `trend` over its defaults, with `more` beside it. */
function screenOf(trend: Partial<TrendDetail> = {}, more: Partial<ShownTrend> = {}): TrendScreen {
  return {
    type: typeOf(),
    shown: {
      trend: {
        id: 90,
        eventTypeId: 'media-storm',
        values: VALUES,
        distinctPlayerCount: 11,
        topContributorValidCount: 9,
        earlierVersionCaseCount: 0,
        notices: [],
        warnings: [],
        casesWithoutWhichVerdictChanges: [],
        lastCalculationChange: null,
        ...trend,
      },
      playerNames: new Map(),
      incompleteProfileCount: 2,
      countsBelowCases: 20,
      ...more,
    },
  };
}

/** Renders the summary of `shown`, checks it against axe and the banned words, and gives its text. */
async function checkSummary(shown: TrendScreen, zone = PARIS): Promise<string> {
  const { container } = render(<TrendSummaryView screen={shown} zone={zone} />);
  assertNoBettingWords(container.textContent);
  await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  return container.textContent;
}

/** The label of a fact: its term's button when it opens a definition, its text otherwise. */
const labelOf = (term: HTMLElement): string =>
  within(term).queryByRole('button')?.textContent ?? term.textContent;

/** The value of the fact labeled `label`, or undefined without that fact. */
function factOf(label: string): HTMLElement | undefined {
  const index = screen.getAllByRole('term').findIndex((term) => labelOf(term) === label);
  return screen.getAllByRole('definition')[index];
}

describe('TrendSummaryView', () => {
  it('[SEN-28] [IHM-48] shows the type, its figures, the tally with the reasons of its cases, and what left it', async () => {
    await checkSummary(screenOf());

    expect(screen.getByText('possible, increase')).toBeVisible();
    expect(screen.getByRole('heading', { level: 2, name: 'Tally' })).toBeVisible();
    expect(
      [
        'Type',
        'Largest share from one player',
        'Valid cases',
        'Excluded (doubtful case)',
        'Not measurable',
        'Left the tally',
      ].map((label) => factOf(label)?.textContent),
    ).toStrictEqual([
      'Media storm',
      '14%',
      '63',
      '7 Unusual stakes 7',
      '1 Box score suspect 1',
      'Deleted 4',
    ]);
  });

  it('[SEN-28] orders the screen: the type, the state of the trend, its figures, its tally, its calculation, then the method notice', async () => {
    const text = await checkSummary(screenOf({ notices: ['recalculating'] }));

    const parts = [
      'Media storm',
      'Recalculation in progress',
      REMINDER,
      'Left the tally',
      'Last calculation',
      'Method and limits',
    ];
    expect(parts.toSorted((a, b) => text.indexOf(a) - text.indexOf(b))).toStrictEqual(parts);
  });

  it('[SEN-30] [SEN-19] shows the reminder with the trend of a withdrawn type, marked archived and without a count of incomplete profiles', async () => {
    await checkSummary({
      ...screenOf({ notices: ['archived'] }, { incompleteProfileCount: null }),
      type: typeOf({ status: 'withdrawn' }),
    });

    expect(screen.getByText('Archived')).toBeVisible();
    expect(screen.getByText(REMINDER)).toBeVisible();
    expect(screen.getByText('possible, increase')).toBeVisible();
    expect(factOf('Players with an incomplete profile')).toBeUndefined();
  });

  it("[SEN-20] [IHM-51] gives the case threshold that the calculation applied, and its date and that of the last parameter change in the owner's zone, linked to its journal entry", async () => {
    await checkSummary(
      screenOf({
        notices: ['recalculating'],
        lastCalculationChange: { changedAt: CHANGED_AT, journalEntryId: 31 },
      }),
      'America/New_York',
    );

    expect(factOf('Case threshold')).toHaveTextContent(/^6$/u);
    expect(factOf('Last calculation')).toHaveTextContent(/^Fri 20 Nov 2026, 03:15$/u);
    expect(screen.getByText('Last complete values of Fri 20 Nov 2026, 03:15')).toBeVisible();
    expect(
      screen.getByRole('link', { name: 'Tuesday 17 November 2026, 19:30 New York time' }),
    ).toHaveAttribute('href', '/journal?entry=31');
  });

  it('[IHM-51] writes no date of a parameter change before any change', async () => {
    await checkSummary(screenOf());

    expect(factOf('Last calculation')).toHaveTextContent(/^Fri 20 Nov 2026, 09:15$/u);
    expect(factOf('Last parameter change')).toBeUndefined();
  });

  it('[IHM-50] closes with the method notice, which opens the method and its limits', async () => {
    await checkSummary(screenOf());

    expect(screen.getByRole('link', { name: 'Method and limits' })).toHaveAttribute(
      'href',
      '/method',
    );
  });

  it('[IHM-15] opens the definition of an event type from its first label', async () => {
    await checkSummary(screenOf());

    expect(screen.getByRole('button', { name: 'Type' })).toBeVisible();
    expect(screen.getByText(definition('eventType').text)).toBeInTheDocument();
  });

  it('[IHM-56] says why a validated research type has no trend, and offers the backtest that finds its cases', async () => {
    await checkSummary({ type: typeOf(), shown: null });

    expect(factOf('Type')).toHaveTextContent(/^Media storm$/u);
    expect(
      screen.getByRole('heading', { level: 2, name: 'No case for this type yet' }),
    ).toBeVisible();
    expect(
      screen.getByText(
        "No event of this type has been found yet, so there is no case and no trend. A backtest looks for a player's past events.",
      ),
    ).toBeVisible();
    expect(screen.getByRole('link', { name: 'Request a backtest' })).toHaveAttribute(
      'href',
      '/backtests',
    );
    expect(screen.queryByText(REMINDER)).not.toBeInTheDocument();
  });

  it('[IHM-56] [SEN-19] offers no backtest to a proposed type, which has no trend until it is validated', async () => {
    await checkSummary({ type: typeOf({ status: 'proposed' }), shown: null });

    expect(screen.getByRole('heading', { level: 2, name: 'No trend for this type' })).toBeVisible();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});

describe('TrendSummary', () => {
  it("[SEN-28] shows the trend of the type of the address, in the owner's zone", async () => {
    vi.mocked(screenContext).mockResolvedValue({ db: DB, zone: 'Asia/Tokyo' });
    vi.mocked(trendScreen).mockResolvedValue(screenOf());

    render(await TrendSummary({ typeId: 'media-storm' }));

    expect(trendScreen).toHaveBeenCalledExactlyOnceWith(DB, 'media-storm');
    expect(factOf('Last calculation')).toHaveTextContent(/^Fri 20 Nov 2026, 17:15$/u);
  });

  it('[CL-IHM-19] asks for a missing page when the address names no type', async () => {
    vi.mocked(screenContext).mockResolvedValue({ db: DB, zone: PARIS });
    vi.mocked(trendScreen).mockResolvedValue(null);

    await expect(TrendSummary({ typeId: 'no-such-type' })).rejects.toMatchObject({
      digest: 'NEXT_HTTP_ERROR_FALLBACK;404',
    });
  });
});
