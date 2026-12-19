import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { toEpochMs, toIsoDate } from '@/lib/time';
import { definition } from '@/lib/wording';

import { SheetOutcomeBlock } from './sheet-outcome';

import type { OutcomeView } from './sheet-outcome';
import type { SheetSnapshot } from '@/lib/alerts';

const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const ZONE = 'Europe/Paris';
const CASE_ID = 12;
// The example of 09: the game of Wednesday 18 November 2026 at 01:30 Paris time, Tuesday
// evening in New York; the sheet closed the same day at 09:10.
const TIP_OFF = toEpochMs(Date.UTC(2026, 10, 18, 0, 30));
const CLOSED_AT = toEpochMs(Date.UTC(2026, 10, 18, 8, 10));

type CaseFacts = NonNullable<OutcomeView['caseDetail']>;
type TrackedFacts = NonNullable<OutcomeView['trackedCase']>;

// The profile after the case: +0.86 on 8 valid cases, 5 historical and 3 tracked.
const PROFILE_AFTER: SheetSnapshot = {
  meanGap: 0.86,
  rangeLow: 0.15,
  rangeHigh: 1.57,
  validCount: 8,
  historicalCount: 5,
  trackedCount: 3,
  excludedCount: 2,
  playerCount: null,
  verdictLevel: 'possible',
  verdictDirection: 'increase',
  profileConfidence: 'low',
  fragile: false,
  validCaseThreshold: 5,
  computedAt: CLOSED_AT,
  detail: null,
};
// The case: index 0.74 against a provisional baseline of mean 0.58 and deviation 0.15,
// a provisional gap of +1.07.
const MEASURED_GAME: NonNullable<CaseFacts['measuredGame']> = {
  id: 40,
  gameDay: toIsoDate('2026-11-17'),
  scheduledStartAt: TIP_OFF,
  isStartTimeTbd: false,
  season: '2026-27',
  opponent: { location: 'Riverton', name: 'Foxes', abbreviation: 'RVF' },
};
const CASE: CaseFacts = {
  measuredGame: MEASURED_GAME,
  performanceIndex: 0.74,
  baseline: {
    season: '2026-27',
    phase: 'regular_season',
    gameCount: 12,
    mean: 0.58,
    standardDeviation: 0.15,
    status: 'provisional',
    isPartial: false,
  },
  normalizedGap: 1.07,
  gapStatus: 'provisional',
  status: 'measured',
  statusReason: null,
  criteria: [],
  decisions: [],
};
// The forecast frozen at tip-off from the player's historical cases: possible, increase,
// +0.95 on 5 cases; the same, chosen late.
const FROZEN = {
  state: 'frozen',
  forecast: {
    source: 'player_profile',
    level: 'possible',
    direction: 'increase',
    announcedMeanGap: 0.95,
    caseCount: 5,
    profileConfidence: 'low',
  },
  frozenAt: TIP_OFF,
} as const;
const LATE = { ...FROZEN, state: 'late' } as const;
// Confirmed against that forecast, on a provisional gap.
const TRACKED: TrackedFacts = {
  category: 'confirmed',
  categoryHistory: [
    { changedAt: CLOSED_AT, category: 'confirmed', normalizedGap: 1.07, gapStatus: 'provisional' },
  ],
  forecast: FROZEN,
  recordingTiming: 'recorded_in_time',
};

/** The outcome of the example's event, its case and its tracking, with the changes given. */
function viewOf(
  caseDetail: Partial<CaseFacts> | null = {},
  trackedCase: Partial<TrackedFacts> | null = {},
  outcome: Partial<OutcomeView['outcome']> = {},
): OutcomeView {
  return {
    outcome: {
      eventId: 31,
      caseId: CASE_ID,
      recordedAt: CLOSED_AT,
      profileAfter: PROFILE_AFTER,
      ...outcome,
    },
    caseDetail: caseDetail === null ? null : { ...CASE, ...caseDetail },
    trackedCase: trackedCase === null ? null : { ...TRACKED, ...trackedCase },
  };
}

const shown = (...views: readonly OutcomeView[]) =>
  render(<SheetOutcomeBlock outcomes={views} zone={ZONE} />).container;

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

/** The facts of the block in their order: each label with its value. */
function factsOf(): readonly (readonly [string, string])[] {
  const values = screen.queryAllByRole('definition');
  return screen.queryAllByRole('term').map((term, index) => {
    const value = values[index];
    return [textOf(term), value === undefined ? '' : textOf(value)];
  });
}

const MEASURED_FACTS = [
  [
    'Measured game',
    'Wednesday 18 November 2026, 01:30 Paris time — Tuesday evening in the US against Riverton Foxes',
  ],
  ['Index', '0.740'],
  ['Season baseline', 'Mean 0.580 SD 0.150 Provisional'],
  ['Gap', '+1.07 Provisional'],
] as const;
const PROFILE_AFTER_FACT = [
  'Profile',
  'Mean gap +0.86 increase Range from +0.15 to +1.57 8 valid cases 8 valid cases: 5 historical, 3 tracked Verdict possible, increase Profile confidence Low 8 valid cases',
] as const;

describe('the outcome block of an alert sheet', () => {
  it('[ALE-27] shows the outcome of the example of 09: the measured game, index, baseline and gap marked provisional, status, category with its reminder, frozen forecast with its source, recording and the profile after the case', () => {
    shown(viewOf());

    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Outcome');
    expect(screen.getByRole('heading', { level: 3 })).toHaveTextContent(
      'Wednesday 18 November 2026, 09:10 Paris time',
    );
    expect(factsOf()).toStrictEqual([
      ...MEASURED_FACTS,
      ['Status', 'Measured'],
      ['Category', 'Confirmed Provisional One case alone proves nothing.'],
      ['Frozen forecast', 'Player profile possible, increase +0.95 5 valid cases'],
      ['Recording', 'Recorded in time'],
      PROFILE_AFTER_FACT,
    ]);
    expect(screen.getByRole('link', { name: 'Open the case' })).toHaveAttribute(
      'href',
      '/cases/12',
    );
  });

  it('[ALE-27] marks the category provisional only while the gap of its last change is', () => {
    const final = {
      changedAt: CLOSED_AT,
      category: 'confirmed',
      normalizedGap: 1.1,
      gapStatus: 'final',
    } as const;
    shown(viewOf({ gapStatus: 'final' }, { categoryHistory: [...TRACKED.categoryHistory, final] }));

    expect(factsOf()[5]).toStrictEqual(['Category', 'Confirmed One case alone proves nothing.']);
  });

  it('[ALE-27] shows the late forecast and a case recorded after tip-off, which does not count as a test', () => {
    shown(viewOf({}, { forecast: LATE, recordingTiming: 'recorded_after_tip_off' }));

    expect(factsOf().slice(6, 8)).toStrictEqual([
      ['Late forecast', 'Player profile possible, increase +0.95 5 valid cases'],
      ['Recording', 'recorded after tip-off, does not count as a test'],
    ]);
  });

  it('[ALE-27] writes "No forecast" when none was in force', () => {
    const none = { state: 'none', frozenAt: TIP_OFF, awaitingLateForecast: false } as const;
    shown(viewOf({}, { forecast: none, category: 'no_forecast' }));

    expect(factsOf().slice(5, 7)).toStrictEqual([
      ['Category', 'No forecast Provisional One case alone proves nothing.'],
      ['Frozen forecast', 'No forecast'],
    ]);
  });

  it('[ALE-27] shows nothing of a forecast, a category or a recording that the case does not have', () => {
    shown(viewOf({}, { forecast: null, category: null, recordingTiming: null }));
    const labels = factsOf().map(([label]) => label);

    expect(labels).toStrictEqual([
      'Measured game',
      'Index',
      'Season baseline',
      'Gap',
      'Status',
      'Profile',
    ]);
  });

  it('[ALE-27] gives an excluded case its criteria, the owner’s with the reason of his latest decision, and a case not measurable its reason', () => {
    const decision = {
      decidedAt: CLOSED_AT,
      kind: 'exclude',
      reinstatementReason: null,
      comment: null,
      previousStatus: 'measured',
      measuredGameId: 40,
    } as const;
    const excluded = viewOf({
      status: 'excluded',
      criteria: [
        { criterion: 'injury_return', condition: 'flagged', triggeringValues: {} },
        { criterion: 'manual', condition: 'flagged', triggeringValues: {} },
      ],
      decisions: [
        { ...decision, exclusionReason: 'playing_time' },
        { ...decision, exclusionReason: 'other_confounding_factor' },
      ],
    });
    const unmeasurable = viewOf(
      {
        status: 'not_measurable',
        statusReason: 'box_score_unavailable',
        performanceIndex: null,
        normalizedGap: null,
      },
      null,
      { eventId: 32 },
    );
    shown(excluded, unmeasurable);

    expect(factsOf().filter(([label]) => label === 'Status')).toStrictEqual([
      [
        'Status',
        'Excluded (doubtful case) Return from injury Excluded by you Other confounding factor',
      ],
      ['Status', 'Not measurable Box score unavailable'],
    ]);
  });

  it('[ALE-27] shows the measured game without an opponent the calendar does not give, and no baseline, index or gap the case does not have', () => {
    shown(
      viewOf({
        measuredGame: { ...MEASURED_GAME, opponent: null },
        baseline: { ...CASE.baseline, mean: null, standardDeviation: null, status: null },
        normalizedGap: 0.2,
        gapStatus: null,
      }),
    );

    expect(factsOf().slice(0, 4)).toStrictEqual([
      ['Measured game', 'Wednesday 18 November 2026, 01:30 Paris time — Tuesday evening in the US'],
      ['Index', '0.740'],
      ['Gap', '+0.20'],
      ['Status', 'Measured'],
    ]);
  });

  it('[ALE-27] shows an outcome without a case by its closure alone, with no link and nothing that suggests a missing value', () => {
    shown(viewOf(null, null, { caseId: null, profileAfter: null }));

    expect(factsOf()).toStrictEqual([]);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3 })).toBeVisible();
  });

  it('[ALE-27] shows nothing while the sheet has no outcome', () => {
    expect(shown()).toBeEmptyDOMElement();
  });

  it('[IHM-15] opens the definition of a term from its first label on the block only', () => {
    shown(viewOf(), viewOf({}, {}, { eventId: 32, caseId: 13 }));

    for (const term of [
      'Measured game',
      'Index',
      'Season baseline',
      'Gap',
      'Category',
      'Frozen forecast',
      'Profile',
    ]) {
      expect(screen.getAllByRole('button', { name: term })).toHaveLength(1);
    }
    expect(screen.queryByRole('button', { name: 'Verdict' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Measured game' })).toHaveAttribute(
      'popovertarget',
      screen.getByText(definition('measuredGame').text, { exact: true }).id,
    );
  });

  it('[IHM-61] passes axe in each state', async () => {
    const container = shown(
      viewOf(),
      viewOf(
        { status: 'not_measurable', statusReason: 'statistics_pending' },
        { forecast: LATE },
        { eventId: 32 },
      ),
      viewOf(null, null, { eventId: 33, caseId: null, profileAfter: null }),
    );

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
