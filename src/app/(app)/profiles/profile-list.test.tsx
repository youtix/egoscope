import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it, onTestFinished } from 'vitest';

import { expectedFalseSignals } from '@/lib/stats-engine';
import { DEFAULT_PARAMS } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';
import { assertNoBettingWords } from '@/lib/wording';

import { ProfileList } from './profile-list';

import type { ProfilesScreen } from './queries';
import type { ProfilesQuery } from './schema';
import type { CalculationValues, ProfileLine } from '@/lib/sensitivity';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const PARIS = 'Europe/Paris';
// Two invented players and two types.
const DARNELL = { id: '5f0c6a3e-9b1d-4c2a-8e7f-1a2b3c4d5e6f', name: 'Darnell Quayle' };
const OREN = { id: '0b8e2f4c-6d1a-4e3b-9c5f-7a8d9e0f1a2b', name: 'Oren Halloway' };
const STORM = { id: 'media-storm', name: 'Media storm' };
const BIRTHDAY = { id: 'birthday', name: "Player's birthday" };
const NO_FILTER: ProfilesQuery = { verdict: null, playerId: null, eventTypeId: null, page: 1 };
// Wednesday 18 November 2026 at 01:30 in Paris.
const CHANGED_AT = toEpochMs(Date.UTC(2026, 10, 18, 0, 30));
const CHANGED_ON = 'Wednesday 18 November 2026, 01:30 Paris time';

type LineShape = Readonly<{
  id: number;
  player?: typeof DARNELL;
  type?: typeof STORM;
  verdict?: CalculationValues['verdict'];
  confidence?: CalculationValues['profileConfidence'];
  validCount?: number;
  trackedValidCount?: number;
  threshold?: number;
  isArchived?: boolean;
}>;

const NO_GAPS: CalculationValues['gaps'] = {
  meanGap: null,
  gapDispersion: null,
  retainedDispersion: null,
  expectedNoise: null,
  signalToNoise: null,
  rangeLow: null,
  rangeHigh: null,
};

/** The values of a profile of `validCount` valid cases, `trackedValidCount` of them tracked and the others historical, with its verdict, confidence and threshold. */
function valuesOf({
  validCount,
  trackedValidCount,
  verdict,
  profileConfidence,
  validCaseThreshold,
}: Pick<CalculationValues, 'verdict' | 'profileConfidence' | 'validCaseThreshold'> &
  Readonly<{ validCount: number; trackedValidCount: number }>): CalculationValues {
  return {
    view: 'all_cases',
    tally: {
      eventCount: validCount,
      caseCount: validCount,
      groupedEventCount: 0,
      awaitingCount: 0,
      validCount,
      excludedCount: 0,
      manuallyExcludedCount: 0,
      notMeasurableCount: 0,
      coOccurringCount: 0,
      provisionalGapCount: 0,
      historicalValidCount: validCount - trackedValidCount,
      trackedValidCount,
      lowResearchConfidenceCount: 0,
      aboveZeroCount: validCount,
      belowZeroCount: 0,
    },
    reasons: { awaitingGame: {}, notMeasurable: {}, excluded: {} },
    exits: {},
    gaps: NO_GAPS,
    verdict,
    isFragile: false,
    profileConfidence,
    confidenceStepDownReasons: [],
    control: { caseCount: 0, ...NO_GAPS, verdict: { level: 'inconclusive', direction: null } },
    dependsOnManualExclusions: false,
    validCaseThreshold,
    computedAt: CHANGED_AT,
  };
}

/** A default-view profile of the list: a probable increase of high confidence on seven valid cases, unless `shape` says otherwise. */
function lineOf(shape: LineShape): ProfileLine {
  const { player = DARNELL, type = STORM } = shape;
  return {
    id: shape.id,
    playerId: player.id,
    playerName: player.name,
    eventTypeId: type.id,
    typeName: type.name,
    values: valuesOf({
      validCount: shape.validCount ?? 7,
      trackedValidCount: shape.trackedValidCount ?? 0,
      verdict: shape.verdict ?? { level: 'probable', direction: 'increase' },
      profileConfidence: shape.confidence ?? 'high',
      validCaseThreshold: shape.threshold ?? 5,
    }),
    isArchived: shape.isArchived ?? false,
  };
}

/** The screen of `profiles` among `total`, filtered by `query`, with `more` over it. */
function screenOf(
  profiles: readonly ProfileLine[],
  more: Partial<ProfilesScreen> & Readonly<{ total?: number }> = {},
): ProfilesScreen {
  const { total = profiles.length, ...rest } = more;
  return {
    query: NO_FILTER,
    listing: {
      filter: {},
      total,
      profiles,
      expectedFalseSignals: expectedFalseSignals(50, DEFAULT_PARAMS),
      lastCalculationChange: null,
    },
    lines: profiles,
    hasNextPage: false,
    players: [DARNELL, OREN],
    types: [STORM, BIRTHDAY],
    zone: PARIS,
    ...rest,
  };
}

const renderList = (list: ProfilesScreen) => render(<ProfileList screen={list} />);

/** The lines of the list, in their order. */
const lines = (): readonly HTMLElement[] => screen.queryAllByRole('article');

// The texts that a line may show: its type, its verdict, its confidence, its valid cases,
// the sentence below the threshold, the label of the verdict and the archived mark.
const LINE_TEXTS = [
  'Media storm',
  "Player's birthday",
  'probable, increase',
  'inconclusive',
  'Medium',
  'Low',
  '7 valid cases',
  '4 valid cases',
  'inconclusive for this player (5 valid cases of the 6 needed)',
  'Verdict',
  'Archived',
] as const;

/** How many times `line` shows each of `texts`, whole. */
const countsIn = (line: HTMLElement, texts: readonly string[]): readonly number[] =>
  texts.map((text) => within(line).queryAllByText(text).length);

/** The labels of the options of the choice `name`. */
const optionsOf = (name: string): readonly (string | null)[] =>
  within(screen.getByRole('combobox', { name }))
    .getAllByRole('option')
    .map((option) => option.textContent);

/**
 * Shows every definition, closed or not: jsdom has no popover API and hides each
 * behind its agent stylesheet's `[popover]:not(:popover-open):not(dialog[open]) {
 * display: none }`, and this rule shows it, to see what names a field while it shows.
 */
function showDefinitions(): void {
  const rule = document.createElement('style');
  rule.textContent = '[popover] { display: block !important; }';
  document.head.append(rule);
  onTestFinished(() => {
    rule.remove();
  });
}

/** The move between the pages of the list, null while it shows none. */
const pages = (): HTMLElement | null =>
  screen.queryByRole('navigation', { name: 'Pages of the profiles' });

/** The status of the move between pages and the address of each of its links. */
function pageMove(): readonly unknown[] {
  const move = within(screen.getByRole('navigation', { name: 'Pages of the profiles' }));
  return [
    move.getByText(/^Page \d+$/u).textContent,
    ...move.queryAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')]),
  ];
}

/** Expects the list to break no WCAG 2.2 A or AA rule and to hold no betting word (IHM-50). */
async function expectSoundScreen(): Promise<void> {
  const results = await axe.run(document.body, WCAG_22_AA);
  expect(results.violations).toStrictEqual([]);
  expect(() => {
    assertNoBettingWords(document.body.textContent);
  }).not.toThrow();
}

describe('ProfileList', () => {
  it('[IHM-49] [CA-IHM-12] states the active "probable" filter with the number kept and the total of every profile', async () => {
    const kept = [1, 2, 3].map((id) => lineOf({ id }));
    renderList(screenOf(kept, { total: 41, query: { ...NO_FILTER, verdict: 'probable' } }));

    expect(screen.getByText('3 "probable" profiles of 41')).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Verdict' })).toHaveDisplayValue('Probable');
    expect(screen.getByRole('link', { name: 'Clear the filters' })).toHaveAttribute(
      'href',
      '/profiles',
    );
    expect(lines()).toHaveLength(3);
    await expectSoundScreen();
  });

  it('[IHM-49] joins the active filters in the order verdict, player, type, and writes one profile in the singular', () => {
    const kept = [lineOf({ id: 4, verdict: { level: 'possible', direction: 'decrease' } })];
    const query: ProfilesQuery = {
      ...NO_FILTER,
      verdict: 'possible',
      playerId: DARNELL.id,
      eventTypeId: STORM.id,
    };
    const { unmount } = renderList(screenOf(kept, { total: 41, query }));
    expect(
      screen.getByText('1 "possible and Darnell Quayle and Media storm" profile of 41'),
    ).toBeVisible();
    unmount();

    renderList(screenOf([], { total: 41, query: { ...NO_FILTER, eventTypeId: BIRTHDAY.id } }));

    expect(screen.getByText('0 "Player\'s birthday" profiles of 41')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Clear the filters' })).toBeVisible();
    expect(
      screen.getByText('No profile matches these filters: clear them to see every profile.'),
    ).toBeVisible();
  });

  it('[IHM-49] states the total alone while no filter applies, and offers no way back to it', () => {
    const { unmount } = renderList(screenOf([lineOf({ id: 1 }), lineOf({ id: 2 })]));
    expect(screen.getByText('2 profiles in all')).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Clear the filters' })).not.toBeInTheDocument();
    unmount();

    renderList(screenOf([lineOf({ id: 1 })]));

    expect(screen.getByText('1 profile in all')).toBeVisible();
  });

  it('[IHM-49] offers every verdict level, every player and every type that the screen gives, after the choice that applies none', () => {
    renderList(screenOf([lineOf({ id: 1 })], { query: { ...NO_FILTER, playerId: OREN.id } }));

    expect(['Verdict', 'Player', 'Type'].map((name) => optionsOf(name))).toStrictEqual([
      ['All verdicts', 'Inconclusive', 'Possible', 'Probable'],
      ['All players', 'Darnell Quayle', 'Oren Halloway'],
      ['All types', 'Media storm', "Player's birthday"],
    ]);
    expect(screen.getByRole('combobox', { name: 'Player' })).toHaveValue(OREN.id);
    expect(screen.getByRole('link', { name: 'Clear the filters' })).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Type' })).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Show the profiles' })).toBeVisible();
  });

  it('[IHM-49] [SEN-38] [SEN-31] [SEN-19] shows each profile with its verdict, confidence and valid cases, below the threshold of its own calculation as inconclusive for the player, and marks the archived one', async () => {
    renderList(
      screenOf([
        lineOf({ id: 1, confidence: 'medium' }),
        lineOf({ id: 2, player: OREN, type: BIRTHDAY, validCount: 5, threshold: 6 }),
        lineOf({
          id: 3,
          player: OREN,
          validCount: 4,
          threshold: 4,
          verdict: { level: 'inconclusive', direction: null },
          confidence: 'low',
          isArchived: true,
        }),
      ]),
    );

    expect(
      lines().map((line) => within(line).getByRole('heading', { level: 2 }).textContent),
    ).toStrictEqual(['Darnell Quayle', 'Oren Halloway', 'Oren Halloway']);
    expect(lines().map((line) => countsIn(line, LINE_TEXTS))).toStrictEqual([
      [1, 0, 1, 0, 1, 0, 1, 0, 0, 1, 0],
      [0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0],
      [1, 0, 0, 1, 0, 1, 0, 1, 0, 1, 1],
    ]);
    expect(
      screen.getByRole('link', { name: "Open the profile of Player's birthday" }),
    ).toHaveAttribute('href', `/players/${OREN.id}/profiles/birthday`);
    await expectSoundScreen();
  });

  it('[SEN-31] [SEN-38] [CL-VUE-13] counts the tracked valid cases with the historical ones against the threshold of the calculation', () => {
    renderList(screenOf([lineOf({ id: 1, validCount: 6, trackedValidCount: 2, threshold: 6 })]));

    const line = screen.getByRole('article');
    expect(within(line).getByText('probable, increase')).toBeVisible();
    expect(within(line).getByText('6 valid cases')).toBeVisible();
    expect(within(line).queryByText(/inconclusive for this player/u)).not.toBeInTheDocument();
    expect(
      within(line)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toStrictEqual(['Profile confidence']);
  });

  it('[IHM-15] [CL-IHM-26] opens the definitions of the three terms beside their filter labels, each field keeping its label alone as its name', async () => {
    showDefinitions();
    renderList(screenOf([lineOf({ id: 1 })]));
    const filter = within(screen.getByRole('search', { name: 'Profiles' }));

    const buttons = filter.getAllByRole('button');
    expect(buttons.map((button) => button.textContent)).toStrictEqual([
      'Verdict',
      'Player',
      'Type',
      'Show the profiles',
    ]);
    const definitions = [
      'The conclusion of a profile or a trend: probable, possible or inconclusive.',
      'An NBA player you put on the follow list.',
      'A category of events, defined by a type sheet you validated.',
    ];
    expect(buttons.slice(0, 3).map((button) => button.getAttribute('popovertarget'))).toStrictEqual(
      definitions.map((text) => screen.getByText(text, { exact: true }).id),
    );
    const [verdict, player, type] = filter.getAllByRole('combobox');
    expect(verdict).toHaveAccessibleName('Verdict');
    expect(player).toHaveAccessibleName('Player');
    expect(type).toHaveAccessibleName('Type');
    await expectSoundScreen();
  });

  it('[IHM-15] [CL-IHM-26] writes "Verdict" as text on every line, the filter above opening it, and opens "Profile confidence" on the first verdict shown alone', () => {
    renderList(
      screenOf([
        lineOf({ id: 1, validCount: 2 }),
        lineOf({ id: 2, player: OREN }),
        lineOf({ id: 3, player: OREN, type: BIRTHDAY }),
      ]),
    );

    const buttons = lines().map((line) =>
      within(line)
        .queryAllByRole('button')
        .map((button) => button.textContent),
    );
    expect(buttons).toStrictEqual([[], ['Profile confidence'], []]);
    expect(
      screen.getAllByText(
        'The conclusion of a profile or a trend: probable, possible or inconclusive.',
      ),
    ).toHaveLength(1);
    expect(
      within(screen.getByRole('heading', { level: 1 })).getByRole('button', { name: 'Profiles' }),
    ).toBeVisible();
  });

  it('[CA-SEN-19] [SEN-41] [CL-SEN-20] shows the 50 evaluated pairs, about 2.3 verdicts at least possible and about 0.1 probable that chance alone would produce, and their shares with two significant digits', () => {
    renderList(screenOf([lineOf({ id: 1 })]));

    expect(screen.getByRole('term')).toHaveTextContent(/^Evaluated pairs$/u);
    expect(screen.getByRole('definition')).toHaveTextContent(/^50$/u);
    expect(
      screen.getByText(
        'Verdicts chance alone would produce: about 2.3 at least possible, about 0.1 probable.',
      ),
    ).toBeVisible();
    expect(
      screen.getByText(
        'Shares chance alone would produce: 4.6% at least possible, 0.27% probable.',
      ),
    ).toBeVisible();
  });

  it('[SEN-37] [CA-SEN-18] [IHM-51] shows the date of the last parameter change linked to its journal entry, and none before any change', () => {
    const changed = screenOf([lineOf({ id: 1 })]);
    const { unmount } = renderList({
      ...changed,
      listing: {
        ...changed.listing,
        lastCalculationChange: { changedAt: CHANGED_AT, journalEntryId: 9 },
      },
    });
    expect(screen.getAllByRole('term').map((term) => term.textContent)).toStrictEqual([
      'Evaluated pairs',
      'Last parameter change',
    ]);
    expect(screen.getByRole('link', { name: CHANGED_ON })).toHaveAttribute(
      'href',
      '/journal?entry=9',
    );
    unmount();

    renderList(changed);

    expect(screen.queryByText('Last parameter change')).not.toBeInTheDocument();
  });

  it.each([
    ['two profiles', [lineOf({ id: 1 }), lineOf({ id: 2, player: OREN })]],
    ['no profile', []],
  ])(
    '[IHM-50] closes the list of %s with the short notice and its link to the method, once',
    (_name, listed) => {
      renderList(screenOf(listed));

      const notice = screen.getByText(
        'A measure of the past, an unproven hypothesis, no betting recommendation',
      );
      const last = lines().at(-1) ?? screen.getByRole('heading', { name: 'No profile to show' });
      expect(last.compareDocumentPosition(notice)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(screen.getByRole('link', { name: 'Method and limits' })).toHaveAttribute(
        'href',
        '/method',
      );
    },
  );

  it('[IHM-56] [IHM-49] says why the list is empty: no profile yet, or none that the filters keep', async () => {
    const { unmount } = renderList(screenOf([], { players: [], types: [] }));
    expect(screen.getByRole('heading', { level: 2, name: 'No profile to show' })).toBeVisible();
    expect(
      screen.getByText(
        'A profile appears once a followed player has an event of a validated type: request a backtest from his page.',
      ),
    ).toBeVisible();
    expect(screen.getByText('0 profiles in all')).toBeVisible();
    await expectSoundScreen();
    unmount();

    renderList(screenOf([], { total: 3, query: { ...NO_FILTER, verdict: 'possible' } }));

    expect(
      screen.getByText('No profile matches these filters: clear them to see every profile.'),
    ).toBeVisible();
    expect(screen.getByText('0 "possible" profiles of 3')).toBeVisible();
  });

  it('[IHM-18] moves to the page before and after, keeping the filters that apply', async () => {
    const query: ProfilesQuery = {
      ...NO_FILTER,
      verdict: 'probable',
      playerId: DARNELL.id,
      page: 2,
    };
    renderList(screenOf([lineOf({ id: 1 })], { query, hasNextPage: true }));

    const kept = `/profiles?verdict=probable&player=${DARNELL.id}`;
    expect(pageMove()).toStrictEqual([
      'Page 2',
      ['Previous page', `${kept}&page=1`],
      ['Next page', `${kept}&page=3`],
    ]);
    await expectSoundScreen();
  });

  it('[IHM-18] gives the last page a link to the page before only, and the first page a link to the next only', () => {
    const { unmount } = renderList(
      screenOf([lineOf({ id: 1 })], { query: { ...NO_FILTER, page: 3 } }),
    );
    expect(pageMove()).toStrictEqual(['Page 3', ['Previous page', '/profiles?page=2']]);
    unmount();

    renderList(screenOf([lineOf({ id: 1 })], { hasNextPage: true }));

    expect(pageMove()).toStrictEqual(['Page 1', ['Next page', '/profiles?page=2']]);
  });

  it('[IHM-18] shows no move between pages when the list holds one page', () => {
    renderList(screenOf([lineOf({ id: 1 })]));

    expect(pages()).not.toBeInTheDocument();
  });

  it('[IHM-18] [IHM-49] [CA-IHM-12] shows the slice and counts every profile that the filter keeps', () => {
    const kept = Array.from({ length: 11 }, (_, index) => lineOf({ id: index + 1 }));
    const query: ProfilesQuery = { ...NO_FILTER, eventTypeId: STORM.id, page: 2 };
    renderList(screenOf(kept, { total: 12, query, lines: kept.slice(10) }));

    expect(lines()).toHaveLength(1);
    expect(screen.getByText('11 "Media storm" profiles of 12')).toBeVisible();
    expect(pageMove()).toStrictEqual([
      'Page 2',
      ['Previous page', '/profiles?type=media-storm&page=1'],
    ]);
  });

  it('[IHM-18] sends the filters without the page, so that a new filter shows the first page', () => {
    renderList(screenOf([lineOf({ id: 1 })], { query: { ...NO_FILTER, page: 2 } }));

    const { elements } = screen.getByRole<HTMLFormElement>('search', { name: 'Profiles' });
    expect(elements.namedItem('type')).not.toBeNull();
    expect(elements.namedItem('page')).toBeNull();
  });
});
