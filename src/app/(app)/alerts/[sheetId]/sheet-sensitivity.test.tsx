import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { paths } from '@/lib/navigation';
import { toEpochMs } from '@/lib/time';
import { assertNoBettingWords, definition } from '@/lib/wording';

import { SheetSensitivity } from './sheet-sensitivity';

import type { SensitivitySectionView } from './sheet-sensitivity';
import type { ProfileFacts } from './sheet-sensitivity-facts';
import type { SheetSnapshot } from '@/lib/alerts';

const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const ZONE = 'Europe/Paris';
const PLAYER = 'Player A';
const TYPE = 'Public humiliation';
const PLAYER_ID = '5d8c2a3e-7b14-4c6f-9a21-3e0f6b8d4c17';
// Tuesday 17 November 2026, 09:05 Paris time, the calculation of the example of 09.
const COMPUTED_AT = toEpochMs(Date.UTC(2026, 10, 17, 8, 5));

// The profile of the example sheet of 09: +0.83 on 7 valid cases, 5 historical and 2
// tracked, from +0.07 to +1.59, 2 excluded, possible, increase, low confidence.
const PROFILE: SheetSnapshot = {
  meanGap: 0.83,
  rangeLow: 0.07,
  rangeHigh: 1.59,
  validCount: 7,
  historicalCount: 5,
  trackedCount: 2,
  excludedCount: 2,
  playerCount: null,
  verdictLevel: 'possible',
  verdictDirection: 'increase',
  profileConfidence: 'low',
  fragile: false,
  validCaseThreshold: 5,
  computedAt: COMPUTED_AT,
  detail: null,
};
// Its benchmark: +0.18 on 61 valid cases from 17 players, from −0.08 to +0.44, inconclusive.
const TREND: SheetSnapshot = {
  meanGap: 0.18,
  rangeLow: -0.08,
  rangeHigh: 0.44,
  validCount: 61,
  historicalCount: null,
  trackedCount: null,
  excludedCount: null,
  playerCount: 17,
  verdictLevel: 'inconclusive',
  verdictDirection: null,
  profileConfidence: 'medium',
  fragile: null,
  validCaseThreshold: null,
  computedAt: COMPUTED_AT,
  detail: null,
};
// Player B of 09: 2 valid cases, both historical, of the 5 needed, +1.40 from −0.01 to +2.81.
const BELOW: SheetSnapshot = {
  ...PROFILE,
  meanGap: 1.4,
  rangeLow: -0.01,
  rangeHigh: 2.81,
  validCount: 2,
  historicalCount: 2,
  trackedCount: 0,
  excludedCount: 0,
  verdictLevel: 'inconclusive',
  verdictDirection: null,
};
// Its trend: +0.09 on 48 valid cases from 15 players, from −0.20 to +0.38, medium confidence.
const BELOW_TREND: SheetSnapshot = {
  ...TREND,
  meanGap: 0.09,
  rangeLow: -0.2,
  rangeHigh: 0.38,
  validCount: 48,
  playerCount: 15,
};
const DECREASE: SheetSnapshot = {
  ...PROFILE,
  meanGap: -0.62,
  rangeLow: -1.3,
  rangeHigh: -0.04,
  verdictDirection: 'decrease',
};

const NO_FACTS: ProfileFacts = {
  confidenceReasons: [],
  warnings: [],
  isIncompleteProfile: false,
  earlierVersionCaseCount: 0,
  excludedByCriterion: [],
};

type Section = SensitivitySectionView['section'];

/** A section of the sheet: a frozen profile and trend of the type, with no mention. */
function viewOf(
  section: Partial<Section> = {},
  facts: Partial<ProfileFacts> = {},
): SensitivitySectionView {
  return {
    section: {
      id: 1,
      eventTypeName: TYPE,
      profileState: 'frozen',
      profileStatusNotice: null,
      typeNotCovered: false,
      profile: PROFILE,
      trend: TREND,
      profileChangedSinceIssue: false,
      currentProfileLink: paths.profile(PLAYER_ID, 'public-humiliation'),
      ...section,
    },
    facts: { ...NO_FACTS, ...facts },
  };
}

const shown = (...views: readonly SensitivitySectionView[]) =>
  render(<SheetSensitivity playerName={PLAYER} sections={views} zone={ZONE} />).container;

/** The words of an element as a person reads them, the definitions of its glossary terms left out. */
function textOf(element: Element): string {
  const words: string[] = [];
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const text = node.textContent?.trim() ?? '';
    if (text !== '' && node.parentElement?.closest('[popover]') === null) {
      words.push(text);
    }
  }
  return words.join(' ');
}

/** The lines of the block in their order: its headings and paragraphs. */
function linesOf(container: Element): readonly string[] {
  return Array.from(container.querySelectorAll('h3, h4, p'), (line) => textOf(line));
}

const EXAMPLE_PROFILE_LINES = [
  'Mean gap +0.83 increase',
  'Range from +0.07 to +1.59',
  '7 valid cases',
  '7 valid cases: 5 historical, 2 tracked',
];
const LAST_CALCULATION = 'Last calculation Tuesday 17 November 2026, 09:05 Paris time';
// The trend of player B, shown first below the threshold.
const BELOW_TREND_LINES = [
  'general trend of the type, does not describe this player',
  'Mean gap +0.09 increase',
  'Range from −0.20 to +0.38',
  '48 valid cases',
  'Players 15',
  'Verdict inconclusive',
  'Profile confidence Medium',
  '48 valid cases',
  'The general trend describes all observed players, not any one of them.',
];
const directionIndex = (lines: readonly string[]) =>
  lines.findIndex((line) => line.includes('season average'));

describe('the sensitivity block of an alert sheet', () => {
  it('[ALE-10] [ALE-11] shows the profile of the example of 09, its direction in full, then the trend benchmark in one line after it', () => {
    const container = shown(
      viewOf(
        {},
        {
          excludedByCriterion: [
            { criterion: 'injury_return', count: 1 },
            { criterion: 'unusual_stakes', count: 1 },
          ],
        },
      ),
    );

    expect(linesOf(container)).toStrictEqual([
      TYPE,
      ...EXAMPLE_PROFILE_LINES,
      'Excluded 2 Return from injury 1 Unusual stakes 1',
      'Verdict possible, increase',
      'Profile confidence Low',
      '7 valid cases',
      'in the past, after this type of event, Player A played on average above his season average',
      'Case threshold 5',
      LAST_CALCULATION,
      'General trend +0.18 61 valid cases Players 17 Range from −0.08 to +0.44 Verdict inconclusive',
    ]);
    assertNoBettingWords(textOf(container));
  });

  it('[ALE-10] writes a negative mean gap as a decrease, with the sentence on playing below the season average, in the same place and style as an increase', () => {
    const increaseBlock = shown(viewOf());
    const increase = within(increaseBlock).getByText(/season average/u);
    const container = shown(viewOf({ profile: DECREASE }));
    const decrease = within(container).getByText(/season average/u);
    const lines = linesOf(container);

    expect(lines).toStrictEqual([
      TYPE,
      'Mean gap −0.62 decrease',
      'Range from −1.30 to −0.04',
      '7 valid cases',
      '7 valid cases: 5 historical, 2 tracked',
      'Excluded 2',
      'Verdict possible, decrease',
      'Profile confidence Low',
      '7 valid cases',
      'in the past, after this type of event, Player A played on average below his season average',
      'Case threshold 5',
      LAST_CALCULATION,
      'General trend +0.18 61 valid cases Players 17 Range from −0.08 to +0.44 Verdict inconclusive',
    ]);
    expect(directionIndex(lines)).toBe(directionIndex(linesOf(increaseBlock)));
    expect([decrease.tagName, decrease.className]).toStrictEqual([
      increase.tagName,
      increase.className,
    ]);
  });

  it('[ALE-12] below the threshold, says the profile is inconclusive for the player, shows the general trend first, then his values marked indicative (player B of 09)', () => {
    const container = shown(viewOf({ profile: BELOW, trend: BELOW_TREND }));

    expect(linesOf(container)).toStrictEqual([
      TYPE,
      'inconclusive for this player (2 valid cases of the 5 needed)',
      ...BELOW_TREND_LINES,
      'indicative',
      'Mean gap +1.40 increase',
      'Range from −0.01 to +2.81',
      '2 valid cases',
      '2 valid cases: 2 historical',
      'Case threshold 5',
      LAST_CALCULATION,
    ]);
  });

  it('[ALE-12] below the threshold with no valid case, shows the trend and no indicative values', () => {
    const none = { ...BELOW, meanGap: null, rangeLow: null, rangeHigh: null, validCount: 0 };
    const container = shown(viewOf({ profile: none, trend: BELOW_TREND }));

    expect(linesOf(container)).toStrictEqual([
      TYPE,
      'inconclusive for this player (0 valid cases of the 5 needed)',
      ...BELOW_TREND_LINES,
      'Case threshold 5',
      LAST_CALCULATION,
    ]);
  });

  it('[ALE-12] treats a profile that reaches the threshold exactly as the player’s own verdict', () => {
    const atThreshold = { ...PROFILE, validCount: 5, historicalCount: 5, trackedCount: 0 };
    const lines = linesOf(shown(viewOf({ profile: atThreshold })));

    expect(lines).not.toContain('inconclusive for this player (5 valid cases of the 5 needed)');
    expect(lines).toContain('Verdict possible, increase');
    expect(lines.at(-1)).toMatch(/^General trend /u);
  });

  it('[ALE-13] writes an inconclusive verdict above the threshold as it is, with the sentence that past cases do not show a reaction', () => {
    const inconclusive = {
      ...PROFILE,
      verdictLevel: 'inconclusive',
      verdictDirection: null,
    } as const;
    const lines = linesOf(shown(viewOf({ profile: inconclusive })));

    expect(lines).toContain('Verdict inconclusive');
    expect(lines).toContain('past cases do not show that Player A reacts to this type of event');
    expect(lines.join(' ')).not.toMatch(/season average/u);
  });

  it('[ALE-14] for a type not covered, says so and shows the trend first and the player’s values as indicative', () => {
    const lines = linesOf(shown(viewOf({ typeNotCovered: true })));

    expect(lines.slice(0, 4)).toStrictEqual([
      TYPE,
      'type not covered by the backtest',
      'general trend of the type, does not describe this player',
      'Mean gap +0.18 increase',
    ]);
    expect(lines).toContain('indicative');
    expect(lines).not.toContain('Verdict possible, increase');
  });

  it('[ALE-09] shows why the confidence is lower, the fragile mark, the warnings and the cases on an earlier sheet version', () => {
    const container = shown(
      viewOf(
        { profile: { ...PROFILE, fragile: true } },
        {
          confidenceReasons: ['high_dispersion', 'fragile_verdict'],
          warnings: [
            { kind: 'confounder_not_separable', criterion: 'unusual_stakes' },
            { kind: 'all_excluded_for_unusual_stakes' },
            { kind: 'birthday_not_recorded' },
            { kind: 'birthday_counted_from', season: '2019-20' },
            { kind: 'team_history_from', season: '2015-16' },
          ],
          isIncompleteProfile: true,
          earlierVersionCaseCount: 3,
        },
      ),
    );

    expect(linesOf(container).slice(9, 19)).toStrictEqual([
      'Fragile',
      'in the past, after this type of event, Player A played on average above his season average',
      'Why lower Cases disagree Fragile verdict',
      'incomplete profile',
      'Criterion switched off for this type: Unusual stakes. The effect cannot be separated from it.',
      'birthday not recorded: no birthday events',
      'Birthday games are counted from the 2019-20 season on.',
      'Team history starts with the 2015-16 season.',
      'Cases on an earlier version 3',
      'Case threshold 5',
    ]);
    expect(screen.getByRole('button', { name: 'Fragile' })).toBeVisible();
  });

  it('[ALE-05] shows a profile being computed, a recalculation and no measured case yet', () => {
    shown(
      viewOf({ id: 1, profileState: 'pending', profile: null }),
      viewOf({ id: 2, profileStatusNotice: 'recalculation_in_progress' }),
      viewOf({ id: 3, profileStatusNotice: 'no_measured_case_yet' }),
    );
    const [pending, recalculating, noCase] = screen.getAllByRole('region', { name: TYPE });

    expect(pending && within(pending).getByText('Profile being computed')).toBeVisible();
    expect(pending && linesOf(pending)).toContain(
      'general trend of the type, does not describe this player',
    );
    expect(
      recalculating && within(recalculating).getByText('Recalculation in progress'),
    ).toBeVisible();
    expect(noCase && within(noCase).getByText('No measured case for this type yet')).toBeVisible();
    expect(screen.queryAllByText('Profile being computed')).toHaveLength(1);
  });

  it('[ALE-19] marks a profile changed since issue, with the link to the current profile, on its section only', () => {
    shown(viewOf({ id: 1 }), viewOf({ id: 2, profileChangedSinceIssue: true }));
    const [unchanged, changed] = screen.getAllByRole('region', { name: TYPE });

    expect(unchanged && within(unchanged).queryByRole('link')).not.toBeInTheDocument();
    expect(changed && within(changed).getByText('Profile changed since issue')).toBeVisible();
    expect(
      changed && within(changed).getByRole('link', { name: `Open the profile of ${TYPE}` }),
    ).toHaveAttribute('href', `/players/${PLAYER_ID}/profiles/public-humiliation`);
    expect(screen.queryAllByText('Profile changed since issue')).toHaveLength(1);
  });

  it('[IHM-15] opens the definition of a term from its first label on the block only', () => {
    shown(viewOf({ id: 1 }), viewOf({ id: 2, profile: { ...PROFILE, fragile: true } }));

    expect(screen.getAllByRole('button', { name: 'Verdict' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Range' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Fragile' })).toHaveLength(1);
    // getByRole finds exactly one button, so the trend's later labels stay plain.
    expect(screen.getByRole('button', { name: 'General trend' })).toHaveAttribute(
      'popovertarget',
      screen.getByText(definition('generalTrend').text, { exact: true }).id,
    );
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Sensitivity to this type');
  });

  it('refuses a conclusive frozen verdict without its direction, which the read never gives', () => {
    const broken = { ...PROFILE, verdictDirection: null };

    expect(() => shown(viewOf({ profile: broken }))).toThrow(
      'A conclusive verdict always has a direction.',
    );
  });

  it('[IHM-61] passes axe in each state', async () => {
    const container = shown(
      viewOf({ id: 1 }, { confidenceReasons: ['high_dispersion'], isIncompleteProfile: true }),
      viewOf({ id: 2, profile: BELOW, trend: BELOW_TREND }),
      viewOf({ id: 3, profileState: 'pending', profile: null, trend: null }),
      viewOf({ id: 4, typeNotCovered: true, profileChangedSinceIssue: true }),
      viewOf({
        id: 5,
        profile: { ...DECREASE, fragile: true },
        profileStatusNotice: 'no_measured_case_yet',
      }),
    );

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
