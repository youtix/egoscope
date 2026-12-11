import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { getParam } from '@/lib/params';
import { getTrend } from '@/lib/sensitivity';
import { getType } from '@/lib/taxonomy';
import { toEpochMs } from '@/lib/time';
import { assertNoBettingWords, definition } from '@/lib/wording';

import { TrendBlock } from './trend-block';

import type { TrendDetail } from '@/lib/sensitivity';
import type { TypeDetail } from '@/lib/taxonomy';

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));
vi.mock(import('@/lib/sensitivity'), () => ({ getTrend: vi.fn() }));
vi.mock(import('@/lib/taxonomy'), () => ({ getType: vi.fn() }));
vi.mock(import('@/lib/params'), () => ({ getParam: vi.fn() }));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

// The connection that the block reads through.
const DB = Object.freeze({ kind: 'the connection of the request' });

const TYPE_ID = 'media-storm';

// The worked example of 08: 63 valid cases of 11 players, a possible increase.
const VALID_CASES = 63;
const DISTINCT_PLAYERS = 11;

/** A trend as `getTrend` reads it: a possible increase on 63 valid cases of 11 players, not archived. */
function trendOf(overrides: Partial<TrendDetail> = {}): TrendDetail {
  const tally = {
    eventCount: 70,
    caseCount: 70,
    groupedEventCount: 0,
    awaitingCount: 0,
    validCount: VALID_CASES,
    excludedCount: 7,
    manuallyExcludedCount: 0,
    notMeasurableCount: 0,
    coOccurringCount: 0,
    provisionalGapCount: 0,
    historicalValidCount: VALID_CASES,
    trackedValidCount: 0,
    lowResearchConfidenceCount: 0,
    aboveZeroCount: 40,
    belowZeroCount: 23,
  };
  const gaps = {
    meanGap: 0.31,
    gapDispersion: 1.12,
    retainedDispersion: 1.12,
    expectedNoise: 0.141,
    signalToNoise: 2.2,
    rangeLow: 0.03,
    rangeHigh: 0.59,
  };
  return {
    id: 1,
    eventTypeId: TYPE_ID,
    values: {
      view: 'all_cases',
      tally,
      reasons: { awaitingGame: {}, notMeasurable: {}, excluded: {} },
      exits: {},
      gaps,
      verdict: { level: 'possible', direction: 'increase' },
      isFragile: false,
      profileConfidence: 'medium',
      confidenceStepDownReasons: [],
      control: {
        caseCount: 0,
        meanGap: null,
        rangeLow: null,
        rangeHigh: null,
        verdict: { level: 'inconclusive', direction: null },
      },
      dependsOnManualExclusions: false,
      validCaseThreshold: 5,
      computedAt: toEpochMs(Date.UTC(2026, 10, 20, 8, 15)),
    },
    distinctPlayerCount: DISTINCT_PLAYERS,
    topContributorValidCount: 9,
    earlierVersionCaseCount: 0,
    notices: [],
    warnings: [],
    casesWithoutWhichVerdictChanges: [],
    lastCalculationChange: null,
    ...overrides,
  };
}

/** The type as `getType` reads it: a validated research type, the media storm, unless `overrides` say otherwise. */
function typeOf(overrides: Partial<TypeDetail> = {}): TypeDetail {
  return {
    id: TYPE_ID,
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

/** Renders the block of the type `type`, whose trend is `trend`, or none. */
async function renderBlock(
  trend: TrendDetail | null,
  timeZone = 'Europe/Paris',
  type: TypeDetail | null = typeOf(),
) {
  getDb.mockResolvedValue({ ok: true, db: DB });
  vi.mocked(getTrend).mockResolvedValue(trend);
  vi.mocked(getParam).mockResolvedValue(timeZone);
  vi.mocked(getType).mockResolvedValue(type);
  return render(await TrendBlock({ typeId: TYPE_ID }));
}

/** Renders the block of `type`, which has no trend. */
async function renderNoTrend(type: TypeDetail | null) {
  return renderBlock(null, 'Europe/Paris', type);
}

// The types that have no trend, by the row of the table of the brief: their state, and for
// a validated type whether it derives from the calendar (SEN-19, CL-BKT-03, CL-TAX-20).
const PROPOSED = typeOf({ status: 'proposed', currentVersionNumber: null });
const REJECTED = typeOf({
  status: 'rejected',
  currentVersionNumber: null,
  rejectionReason: 'not_clean',
});
const WITHDRAWN = typeOf({ status: 'withdrawn', withdrawalReason: 'Merged into another type.' });
const CALENDAR_DERIVED = typeOf({
  id: 'birthday',
  calendarDerivation: 'birthday',
  sheet: { ...typeOf().sheet, name: "Player's birthday", knownInAdvance: true },
});

const NO_TREND_TITLE = 'No trend for this type';
const NO_CASE_TITLE = 'No case for this type yet';
const REQUEST_BACKTEST = 'Request a backtest';

/** The title and the reason of the empty state of the block, and whether it offers a backtest. */
function emptyStateShown(): Readonly<{ title: string; reason: string; requestsBacktest: boolean }> {
  const title = screen.getByRole('heading', { level: 3 });
  return {
    title: title.textContent,
    reason: title.nextElementSibling?.textContent ?? '',
    requestsBacktest: screen.queryByRole('link', { name: REQUEST_BACKTEST }) !== null,
  };
}

describe('TrendBlock', () => {
  it("[IHM-31] [SEN-38] summarizes the type's trend: its verdict with its valid cases and its confidence", async () => {
    await renderBlock(trendOf());

    expect(screen.getByRole('heading', { level: 2, name: 'General trend' })).toBeVisible();
    expect(screen.getByText('possible, increase')).toBeVisible();
    expect(screen.getByText('63 valid cases')).toBeVisible();
    expect(screen.getByText('Medium')).toBeVisible();
    expect(screen.queryByText('Archived')).not.toBeInTheDocument();
  });

  it('[SEN-28] shows the distinct players of the type, read in the default view of that type', async () => {
    await renderBlock(trendOf());

    expect(screen.getByText('Players')).toBeVisible();
    expect(screen.getByText('11')).toBeVisible();
    expect(getTrend).toHaveBeenCalledExactlyOnceWith(DB, { eventTypeId: TYPE_ID });
    expect(getType).not.toHaveBeenCalled();
  });

  it('[SEN-29] writes an inconclusive trend and a low confidence as the trend holds them', async () => {
    const { values } = trendOf();
    await renderBlock(
      trendOf({
        values: {
          ...values,
          verdict: { level: 'inconclusive', direction: null },
          profileConfidence: 'low',
          tally: { ...values.tally, validCount: 1 },
        },
        distinctPlayerCount: 1,
      }),
    );

    expect(screen.getByText('inconclusive')).toBeVisible();
    expect(screen.getByText('Low')).toBeVisible();
    expect(screen.getByText('1 valid case')).toBeVisible();
  });

  it('[SEN-30] accompanies the trend with the reminder that it describes all observed players', async () => {
    await renderBlock(trendOf());

    expect(
      screen.getByText('The general trend describes all observed players, not any one of them.'),
    ).toBeVisible();
  });

  it('[IHM-31] links to the trend screen of the type', async () => {
    await renderBlock(trendOf());

    expect(screen.getByRole('link', { name: 'Open the general trend' })).toHaveAttribute(
      'href',
      '/types/media-storm/trend',
    );
  });

  it('[SEN-19] [IHM-31] marks the trend of a withdrawn type as archived, in words', async () => {
    await renderBlock(trendOf({ notices: ['archived'] }));

    expect(screen.getByText('Archived')).toBeVisible();
    expect(screen.getByText('possible, increase')).toBeVisible();
  });

  it('[CL-SEN-16] [IHM-48] marks a trend being recalculated, next to the date of its last complete values', async () => {
    await renderBlock(trendOf({ notices: ['recalculating'] }));

    expect(screen.getByText('Recalculation in progress')).toBeVisible();
    expect(screen.queryByText('Awaiting statistics')).not.toBeInTheDocument();
    expect(
      screen.getByText('Last complete values of Friday 20 November 2026, 09:15 Paris time'),
    ).toBeVisible();
    expect(screen.getByText('possible, increase')).toBeVisible();
    expect(getParam).toHaveBeenCalledExactlyOnceWith(DB, 'display.timeZone');
  });

  it('[IHM-48] marks a trend that awaits statistics, next to the date of its last complete values', async () => {
    await renderBlock(trendOf({ notices: ['awaiting_statistics'] }));

    expect(screen.getByText('Awaiting statistics')).toBeVisible();
    expect(screen.queryByText('Recalculation in progress')).not.toBeInTheDocument();
    expect(
      screen.getByText('Last complete values of Friday 20 November 2026, 09:15 Paris time'),
    ).toBeVisible();
  });

  it('[IHM-48] marks both a recalculation and a wait for statistics when both hold', async () => {
    await renderBlock(trendOf({ notices: ['recalculating', 'awaiting_statistics'] }));

    expect(screen.getByText('Recalculation in progress')).toBeVisible();
    expect(screen.getByText('Awaiting statistics')).toBeVisible();
    expect(screen.getAllByText(/^Last complete values of /u)).toHaveLength(1);
  });

  it("[CL-TRV-02] [IHM-48] writes the date of the last complete values in the owner's time zone", async () => {
    await renderBlock(trendOf({ notices: ['recalculating'] }), 'America/New_York');

    expect(
      screen.getByText('Last complete values of Friday 20 November 2026, 03:15 New York time'),
    ).toBeVisible();
  });

  it('[IHM-48] writes no mark and no date for a trend that is neither recalculated nor awaiting statistics', async () => {
    await renderBlock(trendOf({ notices: ['archived'] }));

    expect(screen.queryByText('Recalculation in progress')).not.toBeInTheDocument();
    expect(screen.queryByText('Awaiting statistics')).not.toBeInTheDocument();
    expect(screen.queryByText(/Last complete values/u)).not.toBeInTheDocument();
  });

  it.each([
    ['playing_time_too_low', 'Playing time too low'],
    ['injury_return', 'Return from injury'],
    ['unusual_stakes', 'Unusual stakes'],
    ['opponent_strength', 'Opponent strength'],
    ['co_occurring', 'Co-occurring'],
  ] as const)(
    '[CL-SEN-13] shows the permanent warning of the criterion %s switched off for the type',
    async (criterion, label) => {
      await renderBlock(trendOf({ warnings: [{ kind: 'confounder_not_separable', criterion }] }));

      expect(
        screen.getByText(
          `Criterion switched off for this type: ${label}. The effect cannot be separated from it.`,
        ),
      ).toBeVisible();
    },
  );

  it('[CL-SEN-13] shows no banner for a warning of another kind than a criterion switched off', async () => {
    await renderBlock(trendOf({ warnings: [{ kind: 'all_excluded_for_unusual_stakes' }] }));

    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByText(/Criterion switched off/u)).not.toBeInTheDocument();
    expect(screen.getByText('possible, increase')).toBeVisible();
  });

  it('[CL-SEN-13] shows no warning for a type that has no criterion switched off', async () => {
    await renderBlock(trendOf());

    expect(screen.queryByText(/Criterion switched off/u)).not.toBeInTheDocument();
  });

  it('[IHM-56] [BKT-02] shows why a validated research type without any case has no trend, and the backtest that fills it', async () => {
    await renderNoTrend(typeOf());

    expect(screen.getByRole('heading', { level: 2, name: 'General trend' })).toBeVisible();
    expect(screen.getByRole('heading', { level: 3, name: NO_CASE_TITLE })).toBeVisible();
    expect(
      screen.getByText(
        "No event of this type has been found yet, so there is no case and no trend. A backtest looks for a player's past events.",
      ),
    ).toBeVisible();
    expect(screen.getByRole('link', { name: REQUEST_BACKTEST })).toHaveAttribute(
      'href',
      '/backtests',
    );
    expect(screen.queryByRole('link', { name: 'Open the general trend' })).not.toBeInTheDocument();
  });

  it('[SEN-19] [IHM-56] tells a proposed type that it has no trend until it is validated, with no backtest to request', async () => {
    await renderNoTrend(PROPOSED);

    expect(screen.getByRole('heading', { level: 2, name: 'General trend' })).toBeVisible();
    expect(emptyStateShown()).toStrictEqual({
      title: NO_TREND_TITLE,
      reason:
        'A proposed type serves no calculation until you validate it, so it has no case and no trend.',
      requestsBacktest: false,
    });
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('[SEN-19] [IHM-56] tells a rejected type that it has no trend, with no backtest to request', async () => {
    await renderNoTrend(REJECTED);

    expect(emptyStateShown()).toStrictEqual({
      title: NO_TREND_TITLE,
      reason: 'A rejected type serves no calculation, so it has no case and no trend.',
      requestsBacktest: false,
    });
  });

  it('[SEN-19] [IHM-56] [TAX-31] tells a withdrawn type without any case that it has no trend, with no backtest to request', async () => {
    await renderNoTrend(WITHDRAWN);

    expect(emptyStateShown()).toStrictEqual({
      title: NO_TREND_TITLE,
      reason: 'This type is withdrawn and holds no case, so it has no trend.',
      requestsBacktest: false,
    });
  });

  it('[IHM-56] [BKT-02] [CL-BKT-03] tells a validated calendar-derived type that its cases come from the calendar, with no backtest to request', async () => {
    await renderNoTrend(CALENDAR_DERIVED);

    expect(emptyStateShown()).toStrictEqual({
      title: NO_CASE_TITLE,
      reason:
        'Its events come from the calendar of the followed players, not from a backtest: they appear once a followed player has such a game.',
      requestsBacktest: false,
    });
  });

  it('[IHM-56] asks for a missing page when the type without a trend is unknown', async () => {
    await expect(renderNoTrend(null)).rejects.toMatchObject({
      digest: 'NEXT_HTTP_ERROR_FALLBACK;404',
    });
    expect(getType).toHaveBeenCalledExactlyOnceWith(DB, TYPE_ID);
  });

  it('[IHM-15] gives the general trend, the verdict and the profile confidence their definitions at their first label', async () => {
    await renderBlock(trendOf());

    const heading = screen.getByRole('heading', { level: 2 });
    expect(within(heading).getByRole('button', { name: 'General trend' })).toBeVisible();
    expect(screen.getByText(definition('generalTrend').text)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Verdict' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Profile confidence' })).toBeVisible();
  });

  it('[IHM-31] fails, for the error screen to show, when the database cannot be reached', async () => {
    getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(TrendBlock({ typeId: TYPE_ID })).rejects.toThrow(
      'The general trend cannot be read: database-not-configured.',
    );
    expect(getTrend).not.toHaveBeenCalled();
  });

  it.each([
    ['a trend', trendOf(), typeOf()],
    ['an archived trend', trendOf({ notices: ['archived'] }), WITHDRAWN],
    [
      'a trend being recalculated, awaiting statistics, with a criterion switched off',
      trendOf({
        notices: ['recalculating', 'awaiting_statistics'],
        warnings: [{ kind: 'confounder_not_separable', criterion: 'unusual_stakes' }],
      }),
      typeOf(),
    ],
    ['a validated research type without any case', null, typeOf()],
    ['a proposed type', null, PROPOSED],
    ['a rejected type', null, REJECTED],
    ['a withdrawn type without any case', null, WITHDRAWN],
    ['a validated calendar-derived type without any case', null, CALENDAR_DERIVED],
  ])(
    '[IHM-50] [IHM-61] shows no betting word and no accessibility violation for %s',
    async (_name, trend, type) => {
      const { container } = await renderBlock(trend, 'Europe/Paris', type);

      assertNoBettingWords(container.textContent);
      await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    },
  );
});
