import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { coverage, plannedEnds } from '@/lib/backtests';
import { remainingRefusalSum } from '@/lib/imports';
import { getParam } from '@/lib/params';
import { getProfile, listProfiles } from '@/lib/sensitivity';
import { validatedSheets } from '@/lib/taxonomy';
import { toEpochMs, toIsoDate } from '@/lib/time';
import { assertNoBettingWords } from '@/lib/wording';

import { ProfilesBlock } from './profiles-block';

import type { TypeCoverageEntry } from '@/lib/backtests';
import type {
  CalculationValues,
  ProfileDetail,
  ProfileLine,
  ProfileWarning,
  TrendSummary,
} from '@/lib/sensitivity';
import type { CalendarDerivation, ValidatedSheet } from '@/lib/taxonomy';

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));
vi.mock(import('@/lib/sensitivity'), () => ({ getProfile: vi.fn(), listProfiles: vi.fn() }));
const backtests = vi.hoisted(() => ({ coverage: vi.fn(), plannedEnds: vi.fn() }));
vi.mock(import('@/lib/backtests'), async (original) => ({ ...(await original()), ...backtests }));
vi.mock(import('@/lib/imports'), () => ({ remainingRefusalSum: vi.fn() }));
vi.mock(import('@/lib/taxonomy'), () => ({ validatedSheets: vi.fn() }));
vi.mock(import('@/lib/params'), () => ({ getParam: vi.fn() }));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

// The connection that the block reads through.
const DB = Object.freeze({ kind: 'the connection of the request' });
const PLAYER_ID = '5f0c6a3e-9b1d-4c2a-8e7f-1a2b3c4d5e6f';

// The last calculation, Friday 20 November 2026 09:15 in Paris; the imports that covered
// the types, the later one Thursday 19 November 2026 00:30 in Paris, still the 18th in UTC.
const COMPUTED_AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
const EARLIER_IMPORT_AT = toEpochMs(Date.UTC(2026, 5, 2, 9));
const IMPORTED_AT = toEpochMs(Date.UTC(2026, 10, 18, 23, 30));

type Verdict = CalculationValues['verdict'];
type Figures = Readonly<{
  verdict: Verdict;
  confidence: CalculationValues['profileConfidence'];
  historical: number;
  tracked: number;
  gaps: Readonly<{ meanGap: number; rangeLow: number; rangeHigh: number }> | null;
  threshold: number;
}>;

const PROBABLE_INCREASE: Verdict = { level: 'probable', direction: 'increase' };
const INCONCLUSIVE: Verdict = { level: 'inconclusive', direction: null };
// A probable increase on 7 historical cases, of mean +0.80 from +0.12 to +1.48.
const FIGURES: Figures = {
  verdict: PROBABLE_INCREASE,
  confidence: 'high',
  historical: 7,
  tracked: 0,
  gaps: { meanGap: 0.8, rangeLow: 0.12, rangeHigh: 1.48 },
  threshold: 5,
};
const NO_GAPS = { meanGap: null, rangeLow: null, rangeHigh: null };
const NO_DISPERSION = {
  gapDispersion: null,
  retainedDispersion: null,
  expectedNoise: null,
  signalToNoise: null,
};
const ZERO_TALLY = {
  groupedEventCount: 0,
  awaitingCount: 0,
  excludedCount: 0,
  manuallyExcludedCount: 0,
  notMeasurableCount: 0,
  coOccurringCount: 0,
  provisionalGapCount: 0,
  lowResearchConfidenceCount: 0,
  aboveZeroCount: 0,
  belowZeroCount: 0,
};

/** The values of a profile or a trend, `FIGURES` unless told otherwise. */
function valuesOf(figures: Partial<Figures> = {}): CalculationValues {
  const { verdict, confidence, historical, tracked, gaps, threshold } = { ...FIGURES, ...figures };
  const validCount = historical + tracked;
  return {
    view: 'all_cases',
    tally: {
      ...ZERO_TALLY,
      eventCount: validCount,
      caseCount: validCount,
      validCount,
      historicalValidCount: historical,
      trackedValidCount: tracked,
    },
    reasons: { awaitingGame: {}, notMeasurable: {}, excluded: {} },
    exits: {},
    gaps: { ...NO_DISPERSION, ...NO_GAPS, ...gaps },
    verdict,
    isFragile: false,
    profileConfidence: confidence,
    confidenceStepDownReasons: [],
    control: { caseCount: 0, ...NO_GAPS, verdict: INCONCLUSIVE },
    dependsOnManualExclusions: false,
    validCaseThreshold: threshold,
    computedAt: COMPUTED_AT,
  };
}

/** The general trend of a type: a possible increase on 63 valid cases, of mean +0.31. */
function trendOf(eventTypeId: string): TrendSummary {
  return {
    id: 90,
    eventTypeId,
    values: valuesOf({
      verdict: { level: 'possible', direction: 'increase' },
      confidence: 'medium',
      historical: 63,
      gaps: { meanGap: 0.31, rangeLow: 0.03, rangeHigh: 0.59 },
    }),
    distinctPlayerCount: 11,
    topContributorValidCount: 9,
    earlierVersionCaseCount: 0,
    notices: [],
    warnings: [],
  };
}

/** The player's profile of a type, below the threshold its calculation applied when its valid cases are fewer. */
function profileOf(
  eventTypeId: string,
  figures: Partial<Figures> = {},
  more: Partial<ProfileDetail> = {},
): ProfileDetail {
  const values = valuesOf(figures);
  const isBelow = values.tally.validCount < values.validCaseThreshold;
  return {
    id: 1,
    playerId: PLAYER_ID,
    eventTypeId,
    values,
    earlierVersionCaseCount: 0,
    casesWithoutWhichVerdictChanges: [],
    notices: isBelow ? ['below_threshold'] : [],
    warnings: [],
    trend: null,
    lastCalculationChange: null,
    ...more,
  };
}

/** A validated type's sheet, of which the block reads the identifier and the name. */
function sheetOf(id: string, name: string, derivation: CalendarDerivation | null = null) {
  const text = { definition: '', inclusionCriteria: '', exclusionCriteria: '', datingRule: '' };
  return {
    id,
    name,
    versionNumber: 1,
    ...text,
    knownInAdvance: derivation !== null,
    genericExample: '',
    calendarDerivation: derivation,
    coverageThreshold: null,
    switchedOffCriterion: null,
  } satisfies ValidatedSheet;
}

/** A covered period of an import, both days included. */
function periodOf(startOn: string, endOn: string, recordedAt = IMPORTED_AT) {
  return {
    startOn: toIsoDate(startOn),
    endOn: toIsoDate(endOn),
    sheetVersionNumber: 1,
    origin: 'import',
    importId: 1,
    recordedAt,
  } satisfies TypeCoverageEntry['coveredPeriods'][number];
}

/** The player's coverage of a research type, complete up to 18 November 2026 unless told otherwise. */
function coveredOf(eventTypeId: string, more: Partial<TypeCoverageEntry> = {}): TypeCoverageEntry {
  return {
    eventTypeId,
    name: eventTypeId,
    coveredPeriods: [
      periodOf('2019-10-23', '2022-06-30', EARLIER_IMPORT_AT),
      periodOf('2022-07-01', '2026-11-18'),
    ],
    isIncluded: true,
    isCoveredUnderEarlierVersion: false,
    firstUncoveredOn: toIsoDate('2026-11-19'),
    ...more,
  };
}

const NOT_COVERED = { coveredPeriods: [], isIncluded: false, firstUncoveredOn: null };

// The taxonomy's order, which is no alphabetical one: a covered type without any event,
// a probable increase of 7 cases (5 historical, 2 tracked), a possible decrease, an
// inconclusive verdict on a type not covered, and a calendar-derived type below the
// threshold, with its trend and its mention.
const TYPES = [
  sheetOf('fan-vote', 'Fan vote'),
  sheetOf('trade-rumor', 'Trade rumor'),
  sheetOf('contract-year', 'Contract year'),
  sheetOf('media-storm', 'Media storm'),
  sheetOf('birthday', 'Birthday game', 'birthday'),
];
const PROFILES: Readonly<Record<string, ProfileDetail>> = {
  'trade-rumor': profileOf('trade-rumor', { historical: 5, tracked: 2 }),
  'contract-year': profileOf('contract-year', {
    verdict: { level: 'possible', direction: 'decrease' },
    confidence: 'medium',
    gaps: { meanGap: -0.45, rangeLow: -0.85, rangeHigh: -0.05 },
  }),
  'media-storm': profileOf('media-storm', {
    verdict: INCONCLUSIVE,
    confidence: 'low',
    historical: 6,
    gaps: { meanGap: 0.05, rangeLow: -0.75, rangeHigh: 0.85 },
  }),
  birthday: profileOf(
    'birthday',
    {
      verdict: INCONCLUSIVE,
      historical: 2,
      gaps: { meanGap: 1.1, rangeLow: -0.9, rangeHigh: 3.1 },
    },
    { trend: trendOf('birthday'), warnings: [{ kind: 'birthday_not_recorded' }] },
  ),
};
const COVERAGE = [
  coveredOf('fan-vote'),
  coveredOf('trade-rumor'),
  coveredOf('contract-year'),
  coveredOf('media-storm', NOT_COVERED),
];

type Setup = Readonly<{
  types: readonly ValidatedSheet[];
  profiles: Readonly<Record<string, ProfileDetail>>;
  listed: readonly ProfileLine[];
  covered: readonly TypeCoverageEntry[];
  planned: ReadonlyMap<string, string>;
  refusals: number;
}>;

/** Renders the player's block, the reads answering as `setup` says, in Paris time. */
async function renderBlock(setup: Partial<Setup> = {}) {
  const profiles = setup.profiles ?? PROFILES;
  const listed = setup.listed ?? [];
  const noFalseSignal = { evaluatedPairCount: 0, atLeastPossibleCount: 0, probableCount: 0 };
  getDb.mockResolvedValue({ ok: true, db: DB });
  vi.mocked(plannedEnds).mockResolvedValue(setup.planned ?? new Map());
  vi.mocked(validatedSheets).mockResolvedValue(setup.types ?? TYPES);
  vi.mocked(listProfiles).mockResolvedValue({
    filter: { playerId: PLAYER_ID },
    total: listed.length,
    profiles: listed,
    expectedFalseSignals: { ...noFalseSignal, atLeastPossibleShare: 0, probableShare: 0 },
    lastCalculationChange: null,
  });
  const answers = new Map(Object.entries(profiles).map(([id, one]) => [id, Promise.resolve(one)]));
  const none = Promise.resolve(null);
  vi.mocked(getProfile).mockImplementation(
    async (_db, { eventTypeId }) => answers.get(eventTypeId) ?? none,
  );
  vi.mocked(coverage).mockResolvedValue(setup.covered ?? COVERAGE);
  vi.mocked(remainingRefusalSum).mockResolvedValue(setup.refusals ?? 0);
  vi.mocked(getParam).mockResolvedValue('Europe/Paris');
  return render(await ProfilesBlock({ playerId: PLAYER_ID }));
}

/** The line of a type, which its heading names. */
const lineNamed = (typeName: string): HTMLElement =>
  screen.getByRole('listitem', { name: typeName });

/** The texts that the line of a type does not show, each sought whole. */
const missingIn = (typeName: string, texts: readonly string[]): readonly string[] =>
  texts.filter((text) => within(lineNamed(typeName)).queryAllByText(text).length === 0);

/** The warnings of the line of a type. */
const warningsIn = (typeName: string): readonly (string | null)[] =>
  within(lineNamed(typeName))
    .queryAllByRole('listitem')
    .map((item) => item.textContent);

/** A line of the profile list, as `listProfiles` gives it. */
function listedOf(eventTypeId: string, typeName: string, isArchived: boolean): ProfileLine {
  const { values } = profileOf(eventTypeId);
  const player = { playerId: PLAYER_ID, playerName: 'Darnell Quayle' };
  return { id: 7, ...player, eventTypeId, typeName, values, isArchived };
}

const headingsOf = (level: number): readonly (string | null)[] =>
  screen.getAllByRole('heading', { level }).map((heading) => heading.textContent);

describe('ProfilesBlock', () => {
  it('[IHM-23] gives one line per validated type, in the order of the taxonomy, whatever its verdict', async () => {
    await renderBlock();

    expect(screen.getByRole('heading', { level: 2, name: 'Profiles' })).toBeVisible();
    // The names of TYPES, in the order of the taxonomy.
    expect(headingsOf(3)).toStrictEqual(TYPES.map(({ name }) => name));
    expect(validatedSheets).toHaveBeenCalledExactlyOnceWith(DB, 'calculation');
    expect(listProfiles).toHaveBeenCalledExactlyOnceWith(DB, { playerId: PLAYER_ID });
    expect(getProfile).toHaveBeenCalledWith(DB, { playerId: PLAYER_ID, eventTypeId: 'birthday' });
  });

  it('[IHM-23] [IHM-45] [IHM-46] [CA-IHM-09] [CL-IHM-24] writes each verdict with its direction, profile confidence, mean gap, range and valid cases split by origin', async () => {
    await renderBlock();

    const rumor = ['probable, increase', 'High', '+0.80', 'from +0.12 to +1.48', '7 valid cases'];
    const split = '7 valid cases: 5 historical, 2 tracked';
    expect(missingIn('Trade rumor', [...rumor, split])).toStrictEqual([]);
    const contract = ['possible, decrease', 'Medium', '−0.45', 'from −0.85 to −0.05'];
    const historical = '7 valid cases: 7 historical';
    expect(missingIn('Contract year', [...contract, historical])).toStrictEqual([]);
    const storm = ['inconclusive', 'Low', '+0.05', 'from −0.75 to +0.85', '6 valid cases'];
    expect(missingIn('Media storm', storm)).toStrictEqual([]);
  });

  it('[IHM-23] [CA-IHM-20] [SEN-31] shows a pair of 2 valid cases as inconclusive for the player, with the trend under its own title', async () => {
    await renderBlock();

    const line = within(lineNamed('Birthday game'));
    const title = 'general trend of the type, does not describe this player';
    expect(line.getByRole('heading', { level: 4, name: title })).toBeVisible();
    expect(
      missingIn('Birthday game', [
        'inconclusive for this player (2 valid cases of the 5 needed)',
        '+1.10',
        '2 valid cases: 2 historical',
        'possible, increase',
        '+0.31',
        '63 valid cases',
        'The general trend describes all observed players, not any one of them.',
      ]),
    ).toStrictEqual([]);
    expect(line.queryByText('inconclusive')).not.toBeInTheDocument();
  });

  it('[SEN-31] [CL-SEN-15] counts the threshold of the profile own calculation, and shows no trend that does not exist', async () => {
    const empty = profileOf('fan-vote', { historical: 0, gaps: null, threshold: 6 });
    await renderBlock({ profiles: { 'fan-vote': empty } });

    const line = within(lineNamed('Fan vote'));
    expect(
      missingIn('Fan vote', [
        'inconclusive for this player (0 valid cases of the 6 needed)',
        '0 valid cases',
      ]),
    ).toStrictEqual([]);
    expect(line.queryByText('Mean gap')).not.toBeInTheDocument();
    expect(line.queryByRole('heading', { level: 4 })).not.toBeInTheDocument();
  });

  it('[SEN-46] [BKT-06] [CL-SEN-13] lists the warnings of each line, the switched-off criterion on a calendar-derived type too, and no list without any', async () => {
    const counted: ProfileWarning = { kind: 'birthday_counted_from', season: '1996-97' };
    const stakes: ProfileWarning = {
      kind: 'confounder_not_separable',
      criterion: 'unusual_stakes',
    };
    await renderBlock({
      types: [
        sheetOf('media-storm', 'Media storm'),
        sheetOf('contract-year', 'Contract year'),
        sheetOf('rematch', 'Birthday rematch', 'birthday'),
        sheetOf('encore', 'Birthday encore', 'birthday'),
      ],
      profiles: {
        'contract-year': profileOf('contract-year'),
        rematch: profileOf('rematch', {}, { warnings: [counted, stakes] }),
      },
      covered: [coveredOf('media-storm', NOT_COVERED), coveredOf('contract-year')],
      // An import planned the contract year up to its first uncovered day (BKT-06).
      planned: new Map([['contract-year', '2026-11-19']]),
    });

    const names = ['Media storm', 'Contract year', 'Birthday rematch'];
    expect(names.map((name) => warningsIn(name))).toStrictEqual([
      ['type not covered by the backtest'],
      ['incomplete profile'],
      [
        'Birthday games are counted from the 1996-97 season on.',
        'Criterion switched off for this type: Unusual stakes. The effect cannot be separated from it.',
      ],
    ]);
    expect(within(lineNamed('Birthday encore')).queryByRole('list')).not.toBeInTheDocument();
    expect(plannedEnds).toHaveBeenCalledWith(DB, PLAYER_ID);
    expect(missingIn('Birthday encore', ['No case for this type yet'])).toStrictEqual([]);
    const found = /found by the backtest/u;
    expect(within(lineNamed('Media storm')).queryByText(found)).not.toBeInTheDocument();
  });

  it('[SEN-46] [CL-SEN-22] shows the cases on an earlier sheet version and the remaining refusals on each profile', async () => {
    await renderBlock({
      profiles: {
        'trade-rumor': profileOf('trade-rumor', {}, { earlierVersionCaseCount: 3 }),
        'contract-year': profileOf('contract-year'),
      },
      refusals: 4,
    });

    const rumor = ['Cases on an earlier version', '3', 'Remaining refusals', '4'];
    expect(missingIn('Trade rumor', rumor)).toStrictEqual([]);
    expect(missingIn('Contract year', rumor)).toStrictEqual(['Cases on an earlier version', '3']);
    expect(missingIn('Fan vote', ['Remaining refusals'])).toStrictEqual(['Remaining refusals']);
  });

  it('[IHM-56] [SEN-46] [CL-SEN-22] says why a type has no profile, by the backtest of its last import in the owner zone, and shows no count while there are none', async () => {
    await renderBlock();

    expect(screen.queryByText('Cases on an earlier version')).not.toBeInTheDocument();
    expect(screen.queryByText('Remaining refusals')).not.toBeInTheDocument();

    const found = 'no event of this type found by the backtest of Thu 19 Nov 2026';
    expect(missingIn('Fan vote', [found])).toStrictEqual([]);
    const links = within(lineNamed('Fan vote')).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toStrictEqual(['Fan vote']);
  });

  it('[IHM-23] [IHM-24] sums up the profiles by verdict, those below the threshold and the types not covered, and opens each profile', async () => {
    await renderBlock();

    const summary =
      '1 probable, 1 possible, 1 inconclusive, 1 below the case threshold, 1 type not covered by the backtest';
    expect(screen.getByText(summary)).toBeVisible();
    expect(coverage).toHaveBeenCalledExactlyOnceWith(DB, PLAYER_ID);

    const rumor = within(lineNamed('Trade rumor'));
    expect(rumor.getByRole('link', { name: 'Open the profile of Trade rumor' })).toHaveAttribute(
      'href',
      `/players/${PLAYER_ID}/profiles/trade-rumor`,
    );
    const birthday = within(lineNamed('Birthday game'));
    expect(
      birthday.getByRole('link', { name: 'Open the profile of Birthday game' }),
    ).toHaveAttribute('href', `/players/${PLAYER_ID}/profiles/birthday`);
  });

  it('[IHM-23] [SEN-19] counts each level apart, a profile below the threshold only there, and no archived profile', async () => {
    const possible: Verdict = { level: 'possible', direction: 'increase' };
    const withVerdict = (ids: readonly string[], verdict: Verdict) =>
      Object.fromEntries(ids.map((id) => [id, profileOf(id, { verdict })]));
    const ids = ['p1', 'p2', 'p3', 'p4', 'o1', 'o2', 'o3', 'i1', 'i2', 'b1', 'n1', 'n2', 'n3'];
    const notCovered = new Set(['p1', 'p2', 'n1', 'n2', 'n3']);
    await renderBlock({
      types: ids.map((id) => sheetOf(id, id)),
      profiles: {
        ...withVerdict(['p1', 'p2', 'p3', 'p4'], PROBABLE_INCREASE),
        ...withVerdict(['o1', 'o2', 'o3'], possible),
        ...withVerdict(['i1', 'i2'], INCONCLUSIVE),
        b1: profileOf('b1', { verdict: INCONCLUSIVE, historical: 1 }),
        old: profileOf('old', {}, { notices: ['archived'] }),
      },
      listed: [listedOf('old', 'Old type', true)],
      covered: ids.map((id) => (notCovered.has(id) ? coveredOf(id, NOT_COVERED) : coveredOf(id))),
    });

    const summary =
      '4 probable, 3 possible, 2 inconclusive, 1 below the case threshold, 5 types not covered by the backtest';
    expect(screen.getByText(summary)).toBeVisible();
  });

  it('[SEN-19] [IHM-15] presents the archived profiles apart, each marked archived, without opening a definition a second time', async () => {
    await renderBlock({
      profiles: {
        ...PROFILES,
        'trade-rumor': profileOf('trade-rumor', {}, { notices: ['archived'] }),
        'old-type': profileOf('old-type', {}, { notices: ['archived'] }),
      },
      listed: [
        listedOf('trade-rumor', 'Trade rumor', true),
        listedOf('contract-year', 'Contract year', false),
        listedOf('old-type', 'Old type', true),
      ],
    });

    const main = ['Fan vote', 'Contract year', 'Media storm', 'Birthday game'];
    expect(headingsOf(3)).toStrictEqual([...main, 'Archived']);
    const trend = 'general trend of the type, does not describe this player';
    expect(headingsOf(4)).toStrictEqual([trend, 'Trade rumor', 'Old type']);
    expect(missingIn('Old type', ['Archived', 'probable, increase'])).toStrictEqual([]);
    expect(missingIn('Contract year', ['Archived'])).toStrictEqual(['Archived']);
    expect(screen.getAllByRole('button', { name: 'Verdict' })).toHaveLength(1);
  });

  it('[IHM-23] [IHM-55] [SEN-19] keeps the summary of a withdrawn player whose every profile is archived, and never says that no type is validated', async () => {
    // A research type and the birthday type, which gives every player a profile (SEN-19).
    const kept = TYPES.filter(({ id }) => id === 'trade-rumor' || id === 'birthday');
    await renderBlock({
      types: kept,
      listed: kept.map(({ id, name }) => listedOf(id, name, true)),
    });

    expect(screen.queryByRole('heading', { name: 'no validated type' })).not.toBeInTheDocument();
    const summary =
      '0 probable, 0 possible, 0 inconclusive, 0 below the case threshold, 0 types not covered by the backtest';
    expect(screen.getByText(summary)).toBeVisible();
    const trend = 'general trend of the type, does not describe this player';
    expect([3, 4, 5].map((level) => headingsOf(level))).toStrictEqual([
      ['Archived'],
      ['Trade rumor', 'Birthday game'],
      [trend],
    ]);
    const lists = screen.getAllByRole('list');
    const empty = lists.filter((list) => within(list).queryAllByRole('listitem').length === 0);
    expect(empty).toStrictEqual([]);
  });

  it('[IHM-48] [SEN-36] says that a calculation is under way, with the date of the last complete values', async () => {
    await renderBlock({
      profiles: {
        'trade-rumor': profileOf('trade-rumor', {}, { notices: ['recalculating'] }),
        'contract-year': profileOf('contract-year', {}, { notices: ['awaiting_statistics'] }),
        'media-storm': profileOf('media-storm'),
      },
    });

    const lastValues = 'Last complete values of Friday 20 November 2026, 09:15 Paris time';
    const rumor = ['Recalculation in progress', lastValues];
    expect(missingIn('Trade rumor', rumor)).toStrictEqual([]);
    expect(missingIn('Contract year', ['Awaiting statistics', lastValues])).toStrictEqual([]);
    expect(missingIn('Media storm', [lastValues])).toStrictEqual([lastValues]);
  });

  it('[IHM-15] gives the verdict, the confidence, the range and the refusals their definitions at their first label only', async () => {
    await renderBlock({ refusals: 2 });

    const terms = ['Verdict', 'Profile confidence', 'Range', 'Remaining refusals'];
    const rumor = within(lineNamed('Trade rumor'));
    const missing = terms.filter((name) => rumor.queryByRole('button', { name }) === null);
    expect(missing).toStrictEqual([]);
    expect(terms.map((name) => screen.getAllByRole('button', { name }).length)).toStrictEqual([
      1, 1, 1, 1,
    ]);
    expect(missingIn('Contract year', terms)).toStrictEqual([]);
  });

  it('[IHM-55] says that no type is validated yet, and why no profile can exist', async () => {
    await renderBlock({ types: [], covered: [] });

    expect(screen.getByRole('heading', { level: 3, name: 'no validated type' })).toBeVisible();
    expect(screen.queryByText(/below the case threshold/u)).not.toBeInTheDocument();
  });

  it('shows nothing for a malformed identifier, which names no player, and asks the database nothing', async () => {
    getDb.mockClear();

    await expect(ProfilesBlock({ playerId: 'not-a-uuid' })).resolves.toBeNull();
    expect(getDb).not.toHaveBeenCalled();
  });

  it('fails, for the error screen to show, when the database cannot be reached', async () => {
    getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    await expect(ProfilesBlock({ playerId: PLAYER_ID })).rejects.toThrow(
      'The profiles cannot be read: database-not-configured.',
    );
  });

  it.each<[string, Partial<Setup>]>([
    ['every kind of line', {}],
    ['archived profiles', { listed: [listedOf('trade-rumor', 'Trade rumor', true)] }],
    ['no validated type', { types: [], covered: [] }],
  ])(
    '[IHM-50] [IHM-61] shows no betting word and no accessibility violation for %s',
    async (_name, setup) => {
      const { container } = await renderBlock({ ...setup, refusals: 1 });

      assertNoBettingWords(container.textContent);
      await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    },
  );
});
