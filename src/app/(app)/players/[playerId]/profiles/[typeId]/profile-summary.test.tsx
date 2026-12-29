import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { notFound } from 'next/navigation';
import { describe, expect, it, vi } from 'vitest';

import { noQueryDatabase } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';
import { assertNoBettingWords } from '@/lib/wording';

import { recordFirstProfileView } from './first-view-actions';
import { ProfileSummary, ProfileSummaryView } from './profile-summary';
import { profileScreen, screenContext } from './queries';

import type { ProfileScreen } from './queries';
import type { CalculationValues, ProfileDetail, TrendSummary } from '@/lib/sensitivity';
import type { RenderResult } from '@testing-library/react';

vi.mock(import('./queries'), () => ({
  profileScreen: vi.fn(),
  screenContext: vi.fn(),
  profileZoneStatement: vi.fn(),
}));
vi.mock(import('./first-view-actions'), () => ({ recordFirstProfileView: vi.fn() }));
// What `notFound()` throws, so that a test sees the summary give up on an address.
const NOT_FOUND = new Error('not found');
vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  notFound: vi.fn(() => {
    throw NOT_FOUND;
  }),
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const PARIS = 'Europe/Paris';
const PLAYER_ID = '5f0c6a3e-9b1d-4c2a-8e7f-1a2b3c4d5e6f';
const TYPE_ID = 'media-storm';
const TREND_TITLE = 'general trend of the type, does not describe this player';
// The connection that the summary passes to its reads, which it never queries itself.
const { db: DB } = noQueryDatabase();
// The calculation of the values, Friday 20 November 2026 at 09:15 in Paris; the last
// change of a calculation parameter, Wednesday 18 November 2026 at 01:30 in Paris.
const COMPUTED_AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
const CHANGED_AT = toEpochMs(Date.UTC(2026, 10, 18, 0, 30));
const CHANGED_ON = 'Wednesday 18 November 2026, 01:30 Paris time';

const NO_GAPS: CalculationValues['gaps'] = {
  meanGap: null,
  gapDispersion: null,
  retainedDispersion: null,
  expectedNoise: null,
  signalToNoise: null,
  rangeLow: null,
  rangeHigh: null,
};
const TALLY: CalculationValues['tally'] = {
  eventCount: 9,
  caseCount: 9,
  groupedEventCount: 0,
  awaitingCount: 0,
  validCount: 7,
  excludedCount: 2,
  manuallyExcludedCount: 0,
  notMeasurableCount: 0,
  coOccurringCount: 0,
  provisionalGapCount: 0,
  historicalValidCount: 7,
  trackedValidCount: 0,
  lowResearchConfidenceCount: 1,
  aboveZeroCount: 5,
  belowZeroCount: 2,
};

/**
 * The values of a profile of nine cases, seven of them historical valid cases and two
 * excluded, so that no count of the cases passes for that of the valid ones: a probable increase of high
 * confidence, of mean +0.80 from +0.12 to +1.48, five cases above zero, two below and one
 * on a low-confidence event, under a threshold of five cases, with `more` over them.
 */
function valuesOf(
  more: Partial<CalculationValues> = {},
  tally: Partial<CalculationValues['tally']> = {},
): CalculationValues {
  return {
    view: 'all_cases',
    tally: { ...TALLY, ...tally },
    reasons: { awaitingGame: {}, notMeasurable: {}, excluded: {} },
    exits: {},
    gaps: {
      meanGap: 0.8,
      gapDispersion: 0.9,
      retainedDispersion: 1,
      expectedNoise: 0.378,
      signalToNoise: 2.12,
      rangeLow: 0.12,
      rangeHigh: 1.48,
    },
    verdict: { level: 'probable', direction: 'increase' },
    isFragile: false,
    profileConfidence: 'high',
    confidenceStepDownReasons: [],
    control: {
      caseCount: 7,
      ...NO_GAPS,
      verdict: { level: 'inconclusive', direction: null },
    },
    dependsOnManualExclusions: false,
    validCaseThreshold: 5,
    computedAt: COMPUTED_AT,
    ...more,
  };
}

/** The general trend of the media storm: a possible increase on 63 valid cases, of mean +0.31. */
function trendOf(): TrendSummary {
  return {
    id: 90,
    eventTypeId: TYPE_ID,
    values: valuesOf(
      {
        gaps: { ...NO_GAPS, meanGap: 0.31, rangeLow: 0.03, rangeHigh: 0.59 },
        verdict: { level: 'possible', direction: 'increase' },
        profileConfidence: 'medium',
      },
      { validCount: 63, historicalValidCount: 63 },
    ),
    distinctPlayerCount: 11,
    topContributorValidCount: 9,
    earlierVersionCaseCount: 0,
    notices: [],
    warnings: [],
  };
}

/** The player's media-storm profile of `values`, with `more` over it. */
function profileOf(
  more: Partial<ProfileDetail> = {},
  values: CalculationValues = valuesOf(),
): ProfileDetail {
  return {
    id: 1,
    playerId: PLAYER_ID,
    eventTypeId: TYPE_ID,
    values,
    earlierVersionCaseCount: 0,
    casesWithoutWhichVerdictChanges: [],
    notices: [],
    warnings: [],
    trend: null,
    lastCalculationChange: null,
    ...more,
  };
}

/** The screen of `profile` for the invented player Darnell Quayle, with `more` over it. */
function screenOf(
  profile: ProfileDetail = profileOf(),
  more: Partial<ProfileScreen> = {},
): ProfileScreen {
  return {
    profile,
    playerName: 'Darnell Quayle',
    typeName: 'Media storm',
    coverageWarning: null,
    remainingRefusals: 0,
    countsBelowCases: 20,
    ...more,
  };
}

/** Renders the summary of `profile` on a screen with `more`, in Paris time. */
const renderProfile = (
  profile: ProfileDetail = profileOf(),
  more: Partial<ProfileScreen> = {},
): RenderResult => render(<ProfileSummaryView screen={screenOf(profile, more)} zone={PARIS} />);

/** The label of a fact: its term's button when it opens a definition, its text otherwise. */
const labelOf = (term: HTMLElement): string =>
  within(term).queryByRole('button')?.textContent ?? term.textContent;

/** The value of the fact labeled `label`, or undefined without that fact. */
function valueOf(label: string): HTMLElement | undefined {
  const index = screen
    .queryAllByRole('term')
    .map((term) => labelOf(term))
    .indexOf(label);
  return screen.queryAllByRole('definition')[index];
}

/** The texts of the facts labeled `labels`, null for a fact that the screen does not show. */
const factsOf = (labels: readonly string[]): readonly (string | null)[] =>
  labels.map((label) => valueOf(label)?.textContent ?? null);

/** The texts of `texts` that no element of the screen shows whole. */
const missing = (texts: readonly string[]): readonly string[] =>
  texts.filter((text) => screen.queryAllByText(text).length === 0);

/**
 * Expects the screen as it shows to break no WCAG 2.2 A or AA rule and to hold no betting
 * word (IHM-50, SEN-42), as the summary must in each of its states.
 */
async function expectSoundScreen(): Promise<void> {
  const results = await axe.run(document.body, WCAG_22_AA);
  expect(results.violations).toStrictEqual([]);
  expect(() => {
    assertNoBettingWords(document.body.textContent);
  }).not.toThrow();
}

describe('ProfileSummaryView', () => {
  it('[SEN-38] [IHM-45] [IHM-24] [IHM-50] shows the player, the type, the verdict with its confidence, and the mean gap with its range and valid cases', async () => {
    renderProfile();

    expect(factsOf(['Player', 'Type'])).toStrictEqual(['Darnell Quayle', 'Media storm']);
    expect(missing(['probable, increase', 'High', '+0.80', 'from +0.12 to +1.48'])).toStrictEqual(
      [],
    );
    // The verdict writes its own count of the valid cases, and so does the mean gap.
    expect(screen.getAllByText('7 valid cases')).toHaveLength(2);
    expect(missing(['Fragile', 'Why lower', TREND_TITLE])).toHaveLength(3);
    await expectSoundScreen();
  });

  it("[IHM-17] leads from the player's name to their page and from the type's name to its sheet", () => {
    renderProfile();

    expect(screen.getByRole('link', { name: 'Darnell Quayle' })).toHaveAttribute(
      'href',
      `/players/${PLAYER_ID}`,
    );
    expect(screen.getByRole('link', { name: 'Media storm' })).toHaveAttribute(
      'href',
      `/types/${TYPE_ID}`,
    );
  });

  it('[SEN-20] [SEN-39] [CA-SEN-20] [CL-SEN-21] writes the proportions as counts while the valid cases stay one below the parameter in force, and the figures of the gaps', async () => {
    renderProfile(profileOf(), { countsBelowCases: 8 });

    expect(
      factsOf([
        'Above zero',
        'Below zero',
        'Cases on low-confidence events',
        'Dispersion',
        'Expected noise',
        'Signal-to-noise',
      ]),
    ).toStrictEqual(['5 of 7', '2 of 7', '1 of 7', '0.90', '0.378', '2.12']);
    await expectSoundScreen();
  });

  it('[CA-SEN-20] [SEN-39] [CL-SEN-21] writes the proportions as percentages once the valid cases reach the parameter in force', async () => {
    renderProfile(profileOf(), { countsBelowCases: 7 });

    expect(factsOf(['Above zero', 'Below zero', 'Cases on low-confidence events'])).toStrictEqual([
      '71%',
      '29%',
      '14%',
    ]);
    await expectSoundScreen();
  });

  it('[SEN-20] [CL-VUE-13] counts in the tally every valid case, the tracked ones with the historical', () => {
    renderProfile(profileOf({}, valuesOf({}, { historicalValidCount: 5, trackedValidCount: 2 })));

    expect(factsOf(['Valid cases'])).toStrictEqual(['7']);
  });

  it('[CA-IHM-09] [IHM-46] splits the valid cases by origin, 5 historical and 2 tracked, and still splits those of one origin', async () => {
    const tracked = valuesOf({}, { historicalValidCount: 5, trackedValidCount: 2 });
    const { unmount } = renderProfile(profileOf({}, tracked));

    expect(screen.getByText('7 valid cases: 5 historical, 2 tracked')).toBeVisible();
    await expectSoundScreen();
    unmount();
    renderProfile();
    expect(screen.getByText('7 valid cases: 7 historical')).toBeVisible();
  });

  it('[SEN-31] [IHM-24] writes below the threshold the case threshold that the calculation of the profile applied, and gives a verdict to a profile that reaches it', async () => {
    // Five valid cases under a threshold of six, then four under a threshold of four: no
    // fixed threshold puts both on the right side.
    const values = valuesOf(
      { verdict: { level: 'inconclusive', direction: null }, validCaseThreshold: 6 },
      { caseCount: 7, validCount: 5, historicalValidCount: 5, excludedCount: 2 },
    );
    const { unmount } = renderProfile(profileOf({ notices: ['below_threshold'] }, values));

    expect(
      screen.getByText('inconclusive for this player (5 valid cases of the 6 needed)'),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Verdict' })).not.toBeInTheDocument();
    expect(factsOf(['Case threshold'])).toStrictEqual(['6']);
    await expectSoundScreen();
    unmount();
    const reached = valuesOf(
      { validCaseThreshold: 4 },
      { validCount: 4, historicalValidCount: 4, aboveZeroCount: 3, belowZeroCount: 1 },
    );
    renderProfile(profileOf({}, reached));
    expect(screen.getByRole('button', { name: 'Verdict' })).toBeVisible();
    expect(screen.queryByText(/inconclusive for this player/u)).not.toBeInTheDocument();
  });

  it('[SEN-27] [SEN-31] [SEN-38] [IHM-45] [CL-SEN-32] puts no verdict on a profile below the threshold, and only says in its checks what verdict the control would give', async () => {
    // Four valid cases and three excluded ones: the control counts seven, past the threshold.
    const values = valuesOf(
      {
        verdict: { level: 'inconclusive', direction: null },
        profileConfidence: 'low',
        control: {
          caseCount: 7,
          ...NO_GAPS,
          verdict: { level: 'probable', direction: 'increase' },
        },
      },
      { validCount: 4, historicalValidCount: 4, excludedCount: 3 },
    );
    renderProfile(profileOf({ notices: ['below_threshold'] }, values));

    expect(
      screen.getByText('inconclusive for this player (4 valid cases of the 5 needed)'),
    ).toBeVisible();
    // The closed definitions of the glossary terms are no text that the screen shows, and
    // the direction of the mean gap is no verdict.
    const shown = screen.queryAllByText(/probable|possible/u, {
      ignore: 'script, style, [popover], [popover] *',
    });
    expect(shown.map((element) => element.textContent)).toStrictEqual([
      'The verdict would be probable, increase.',
    ]);
    expect(valueOf('Including excluded cases')).toContainElement(shown[0] ?? null);
    expect(screen.queryByRole('button', { name: 'Verdict' })).not.toBeInTheDocument();
    await expectSoundScreen();
  });

  it('[CA-SEN-13] [SEN-31] [IHM-24] shows a profile below the threshold as inconclusive for the player, with his mean gap and the trend under its own title', async () => {
    const values = valuesOf(
      {
        gaps: { ...NO_GAPS, meanGap: 1.1, rangeLow: -0.2, rangeHigh: 2.4 },
        verdict: { level: 'inconclusive', direction: null },
        profileConfidence: 'low',
      },
      { validCount: 4, historicalValidCount: 4, aboveZeroCount: 3, belowZeroCount: 1 },
    );
    const below = profileOf({ notices: ['below_threshold'], trend: trendOf() }, values);
    renderProfile(below);
    const trend = within(screen.getByRole('region', { name: TREND_TITLE }));

    expect(
      missing([
        'inconclusive for this player (4 valid cases of the 5 needed)',
        '+1.10',
        'from −0.20 to +2.40',
        '4 valid cases',
      ]),
    ).toStrictEqual([]);
    expect(
      [
        'possible, increase',
        'Medium',
        '+0.31',
        'The general trend describes all observed players, not any one of them.',
      ].filter((text) => trend.queryAllByText(text).length === 0),
    ).toStrictEqual([]);
    // The trend's verdict and its mean gap each write the trend's valid cases, not its cases.
    expect(trend.getAllByText('63 valid cases')).toHaveLength(2);
    await expectSoundScreen();
  });

  it("[IHM-15] [CL-IHM-26] [SEN-31] opens the definition of the verdict from its first label only, the trend's when the player has none", async () => {
    const below = profileOf(
      { notices: ['below_threshold'], trend: trendOf() },
      valuesOf({}, { validCount: 4, historicalValidCount: 4 }),
    );
    const { unmount } = renderProfile(below);
    const trend = within(screen.getByRole('region', { name: TREND_TITLE }));

    expect(screen.getAllByRole('button', { name: 'Verdict' })).toStrictEqual([
      trend.getByRole('button', { name: 'Verdict' }),
    ]);
    unmount();
    renderProfile(profileOf({ trend: trendOf() }));
    const laterTrend = within(screen.getByRole('region', { name: TREND_TITLE }));
    expect(
      ['Verdict', 'Range'].map((name) => screen.getAllByRole('button', { name }).length),
    ).toStrictEqual([1, 1]);
    // The player's labels come first on the screen: the trend's are plain.
    expect(
      ['Verdict', 'Range'].map((name) => laterTrend.queryByRole('button', { name })),
    ).toStrictEqual([null, null]);
    expect(screen.queryByText(/inconclusive for this player/u)).not.toBeInTheDocument();
    await expectSoundScreen();
  });

  it('[SEN-25] [SEN-26] [CL-SEN-14] gives the reasons the confidence stepped down and the cases without which the fragile verdict changes, each linked to its sheet', async () => {
    const values = valuesOf({
      isFragile: true,
      profileConfidence: 'low',
      confidenceStepDownReasons: ['high_dispersion', 'fragile_verdict'],
    });
    renderProfile(profileOf({ casesWithoutWhichVerdictChanges: [41, 57] }, values));
    const whyLower = valueOf('Why lower');
    const reasons = whyLower === undefined ? [] : within(whyLower).getAllByRole('listitem');
    const links = screen.getAllByRole('link', { name: /^The verdict no longer holds/u });

    expect(reasons.map((item) => item.textContent)).toStrictEqual([
      'Cases disagree',
      'Fragile verdict',
    ]);
    expect(screen.getByRole('button', { name: 'Fragile' })).toBeVisible();
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toStrictEqual([
      ['The verdict no longer holds without case 41.', '/cases/41'],
      ['The verdict no longer holds without case 57.', '/cases/57'],
    ]);
    await expectSoundScreen();
  });

  it('[SEN-26] [CL-SEN-14] writes a fragile verdict alone when no case is named, with no list of cases', async () => {
    const { unmount } = renderProfile();
    const listCount = screen.queryAllByRole('list').length;
    unmount();
    renderProfile(profileOf({}, valuesOf({ isFragile: true })));

    expect(screen.getByRole('button', { name: 'Fragile' })).toBeVisible();
    expect(screen.queryByRole('link', { name: /no longer holds/u })).not.toBeInTheDocument();
    expect(screen.queryAllByRole('list')).toHaveLength(listCount);
    await expectSoundScreen();
  });

  it('[SEN-20] [CL-SEN-15] writes a dash for the figures that one case does not define', async () => {
    const values = valuesOf(
      { gaps: { ...NO_GAPS, meanGap: 0.4, rangeLow: 0.4, rangeHigh: 0.4 } },
      { validCount: 1, historicalValidCount: 1, aboveZeroCount: 1, belowZeroCount: 0 },
    );
    renderProfile(profileOf({}, values));

    expect(
      factsOf(['Above zero', 'Dispersion', 'Expected noise', 'Signal-to-noise']),
    ).toStrictEqual(['1 of 1', '—', '—', '—']);
    await expectSoundScreen();
  });

  it('[SEN-20] [CL-SEN-15] shows neither a mean gap nor figures without a valid case', async () => {
    const values = valuesOf(
      {
        gaps: NO_GAPS,
        verdict: { level: 'inconclusive', direction: null },
        profileConfidence: 'low',
      },
      { validCount: 0, historicalValidCount: 0, aboveZeroCount: 0, belowZeroCount: 0 },
    );
    renderProfile(profileOf({ notices: ['below_threshold'] }, values));

    expect(
      missing(['inconclusive for this player (0 valid cases of the 5 needed)', '0 valid cases']),
    ).toStrictEqual([]);
    expect(screen.queryByText('Mean gap')).not.toBeInTheDocument();
    expect(factsOf(['Above zero'])).toStrictEqual([null]);
    await expectSoundScreen();
  });

  it('[IHM-15] [CL-IHM-26] opens the definition of the range from the checks when no mean gap shows before them, and from the first label only', async () => {
    const control: CalculationValues['control'] = {
      caseCount: 2,
      ...NO_GAPS,
      meanGap: -0.2,
      rangeLow: -0.9,
      rangeHigh: 0.5,
      verdict: { level: 'inconclusive', direction: null },
    };
    const noValidCase = valuesOf(
      {
        gaps: NO_GAPS,
        verdict: { level: 'inconclusive', direction: null },
        profileConfidence: 'low',
        control,
      },
      { validCount: 0, historicalValidCount: 0, aboveZeroCount: 0, belowZeroCount: 0 },
    );
    const { unmount } = renderProfile(profileOf({ notices: ['below_threshold'] }, noValidCase));
    const checks = valueOf('Including excluded cases');

    expect(screen.getAllByRole('button', { name: 'Range' })).toStrictEqual(
      checks === undefined ? [] : [within(checks).getByRole('button', { name: 'Range' })],
    );
    await expectSoundScreen();
    unmount();
    renderProfile(profileOf({}, valuesOf({ control })));
    const laterChecks = valueOf('Including excluded cases');
    expect(screen.getAllByRole('button', { name: 'Range' })).toHaveLength(1);
    expect(
      laterChecks === undefined
        ? 'no checks'
        : [
            within(laterChecks).queryByRole('button', { name: 'Range' }),
            within(laterChecks).getByText('Range').tagName,
          ],
    ).toStrictEqual([null, 'SPAN']);
  });

  it('[SEN-20] [IHM-24] [IHM-51] [CA-IHM-17] gives the threshold in force, the date of the last calculation and that of the last parameter change, linked to its journal entry', async () => {
    const change = { changedAt: CHANGED_AT, journalEntryId: 12 };
    renderProfile(
      profileOf({ lastCalculationChange: change }, valuesOf({ validCaseThreshold: 8 })),
    );

    expect(factsOf(['Case threshold', 'Last calculation'])).toStrictEqual([
      '8',
      'Friday 20 November 2026, 09:15 Paris time',
    ]);
    expect(screen.getByRole('link', { name: CHANGED_ON })).toHaveAttribute(
      'href',
      '/journal?entry=12',
    );
    await expectSoundScreen();
  });

  it('[IHM-51] [CL-IHM-12] writes the date of a parameter change without a journal entry alone, and none before any change', async () => {
    const change = { changedAt: CHANGED_AT, journalEntryId: null };
    const { unmount } = renderProfile(profileOf({ lastCalculationChange: change }));

    expect(factsOf(['Last parameter change'])).toStrictEqual([CHANGED_ON]);
    expect(screen.queryByRole('link', { name: CHANGED_ON })).not.toBeInTheDocument();
    await expectSoundScreen();
    unmount();
    renderProfile();
    expect(factsOf(['Last parameter change'])).toStrictEqual([null]);
  });

  it('[SEN-42] [IHM-50] closes with the method notice, which opens the method and its limits', () => {
    renderProfile();

    expect(
      screen.getByText('A measure of the past, an unproven hypothesis, no betting recommendation'),
    ).toBeVisible();
    expect(screen.getByRole('link', { name: 'Method and limits' })).toHaveAttribute(
      'href',
      '/method',
    );
  });

  it('[SEN-46] [IHM-48] [CL-SEN-13] shows the warnings and the recalculation in progress beside the last dated values', async () => {
    const warned = profileOf({
      notices: ['recalculating'],
      warnings: [{ kind: 'all_excluded_for_unusual_stakes' }],
    });
    renderProfile(warned, { coverageWarning: 'incomplete_profile', remainingRefusals: 2 });

    expect(
      missing([
        'Recalculation in progress',
        'Last complete values of Friday 20 November 2026, 09:15 Paris time',
        'Incomplete profile',
        'all cases are excluded for unusual stakes',
      ]),
    ).toStrictEqual([]);
    expect(screen.getByRole('button', { name: 'Remaining refusals' })).toBeVisible();
    await expectSoundScreen();
  });
});

describe('ProfileSummary', () => {
  it('[IHM-24] [IHM-53] reads the screen of the address and records the first profile viewed once it shows', async () => {
    vi.mocked(screenContext).mockResolvedValue({ db: DB, zone: PARIS });
    vi.mocked(profileScreen).mockResolvedValue(screenOf());
    vi.mocked(recordFirstProfileView).mockResolvedValue('recorded');

    render(await ProfileSummary({ playerId: PLAYER_ID, typeId: TYPE_ID }));

    expect(profileScreen).toHaveBeenCalledExactlyOnceWith(DB, PLAYER_ID, TYPE_ID);
    expect(factsOf(['Player'])).toStrictEqual(['Darnell Quayle']);
    expect(recordFirstProfileView).toHaveBeenCalledOnce();
  });

  it('[CL-IHM-19] gives up on an address that names no profile', async () => {
    vi.mocked(screenContext).mockResolvedValue({ db: DB, zone: PARIS });
    vi.mocked(profileScreen).mockResolvedValue(null);

    await expect(ProfileSummary({ playerId: PLAYER_ID, typeId: 'no-such-type' })).rejects.toBe(
      NOT_FOUND,
    );
    expect(notFound).toHaveBeenCalledOnce();
  });
});
