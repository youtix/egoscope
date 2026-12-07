import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { validationRows } from '@/lib/stats-engine';
import { assertNoBettingWords, definition } from '@/lib/wording';
import engineParams from '@data/fixtures/stats-engine/engine-params.json';

import { SeparateParts } from './separate-parts';

import type {
  EngineParams,
  RegroupingExit,
  TableForecast,
  TableHistoricalCase,
  TableTrackedCase,
  TrackedCaseOutcome,
  ValidationRow,
} from '@/lib/stats-engine';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

// The registry's defaults. JSON gives the baseline phase as a string, which the comparison
// narrows to a BaselinePhase.
const PARAMS: EngineParams = {
  ...engineParams,
  games: {
    ...engineParams.games,
    postseasonBaseline:
      engineParams.games.postseasonBaseline === 'regular_season' ? 'regular_season' : 'postseason',
  },
};
const DISPLAY = {
  countsBelowCases: PARAMS.sensitivity.countsBelowCases,
  minTrackedCasesForAssessment: PARAMS.tracking.minTrackedCasesForAssessment,
};

// Invented identifiers and instants in milliseconds: a case is created at CREATED_AT, before
// its games, which start at START, unless it is recorded after tip-off, at AFTER.
const PLAYER = 'player-a';
const TYPE = 'type-x';
const CREATED_AT = 1000;
const START = 10_000;
const AFTER = START + 500;

const FROZEN: TableForecast = {
  state: 'frozen',
  forecast: {
    source: 'player_profile',
    level: 'possible',
    direction: 'increase',
    announcedMeanGap: 0.95,
    caseCount: 12,
    profileConfidence: 'medium',
  },
};
const LATE: TableForecast = {
  ...FROZEN,
  state: 'late',
  forecast: { ...FROZEN.forecast, announcedMeanGap: 1 },
};

function measured(
  normalizedGap: number,
  gapStatus: 'final' | 'provisional' = 'final',
): TrackedCaseOutcome {
  return { status: 'measured', measuredGameStartAt: START, normalizedGap, gapStatus };
}

const EXCLUDED: TrackedCaseOutcome = {
  status: 'excluded',
  measuredGameStartAt: START,
  normalizedGap: 0.5,
  gapStatus: 'provisional',
};
const PENDING: TrackedCaseOutcome = { status: 'awaiting_game', measuredGameStartAt: null };
const NOT_MEASURABLE: TrackedCaseOutcome = { status: 'not_measurable', measuredGameStartAt: null };

function trackedCase(caseId: number, overrides: Partial<TableTrackedCase> = {}): TableTrackedCase {
  return {
    caseId,
    playerId: PLAYER,
    eventTypeId: TYPE,
    createdAt: CREATED_AT,
    expectedGameStartAt: START,
    outcome: measured(0.5),
    frozenForecast: FROZEN,
    isCoOccurring: false,
    decisions: [],
    allEventsDismissedAt: null,
    ...overrides,
  };
}

/** The cases `from` to `from + count - 1`, each built by `make`. */
function casesOf(
  from: number,
  count: number,
  make: (caseId: number) => TableTrackedCase,
): TableTrackedCase[] {
  return Array.from({ length: count }, (_, index) => make(from + index));
}

const REGROUPING_EXIT: RegroupingExit = {
  playerEventId: 1,
  playerId: PLAYER,
  eventTypeId: TYPE,
  overallSubrow: 'possible_profile',
  gapInForecastDirection: 0.6,
};

// A valid historical case of the row, which its testing set shows and its late part does not.
const HISTORICAL_CASE: TableHistoricalCase = {
  caseId: 1,
  playerId: PLAYER,
  eventTypeId: TYPE,
  measuredGameScheduledStartAt: START,
  normalizedGap: 0.4,
};

/**
 * The overall row of `trackedCases`, `regroupingExits` and `historicalCases`, as the engine
 * computes it.
 */
function overallRow(
  trackedCases: readonly TableTrackedCase[],
  regroupingExits: readonly RegroupingExit[] = [],
  historicalCases: readonly TableHistoricalCase[] = [HISTORICAL_CASE],
): ValidationRow {
  const [overall] = validationRows(
    {
      eventTypes: [{ eventTypeId: TYPE, status: 'validated' }],
      players: [{ playerId: PLAYER, status: 'active' }],
      trackedCases,
      regroupingExits,
      historicalCases,
    },
    PARAMS,
  );
  if (overall?.scope !== 'overall') {
    throw new Error('The table has no overall row.');
  }
  return overall;
}

// Three late-forecast cases with a provisional gap of +1; one recorded after tip-off; three
// excluded, with a provisional gap; two not measurable, one co-occurring; four pending, all
// co-occurring; one taken out of the counts after tip-off, with a gap of -0.8, beside a
// regrouping exit with a gap of +0.6; one brought in, with a provisional gap of +0.3; one whose
// measured game changed, without a forecast.
const MIXED = overallRow(
  [
    ...casesOf(1, 3, (caseId) =>
      trackedCase(caseId, { outcome: measured(1, 'provisional'), frozenForecast: LATE }),
    ),
    trackedCase(4, { createdAt: AFTER }),
    ...casesOf(5, 3, (caseId) => trackedCase(caseId, { outcome: EXCLUDED })),
    trackedCase(8, { outcome: NOT_MEASURABLE, frozenForecast: null }),
    trackedCase(9, { outcome: NOT_MEASURABLE, frozenForecast: null, isCoOccurring: true }),
    ...casesOf(10, 4, (caseId) => trackedCase(caseId, { outcome: PENDING, isCoOccurring: true })),
    trackedCase(14, {
      outcome: measured(-0.8),
      decisions: [{ effect: 'exit', decidedAt: AFTER, replacedGameStartAt: null }],
    }),
    trackedCase(15, {
      outcome: measured(0.3, 'provisional'),
      decisions: [{ effect: 'entry', decidedAt: AFTER, replacedGameStartAt: null }],
    }),
    trackedCase(16, {
      frozenForecast: null,
      decisions: [{ effect: 'measured_game_change', decidedAt: AFTER, replacedGameStartAt: null }],
    }),
  ],
  [REGROUPING_EXIT],
);

/** The value that a definition list of `container` gives `term`. */
function valueOf(container: HTMLElement, term: string): HTMLElement {
  const index = within(container)
    .getAllByRole('term')
    .findIndex((item) => item.textContent === term);
  const value = within(container).getAllByRole('definition')[index];
  if (value === undefined) {
    throw new Error(`No definition list gives ${term} a value.`);
  }
  return value;
}

function textOf(container: HTMLElement, term: string): string {
  return valueOf(container, term).textContent;
}

/** The texts of the paragraphs of the value that a definition list of `container` gives `term`. */
function linesOf(container: HTMLElement, term: string): string[] {
  return within(valueOf(container, term))
    .getAllByRole('paragraph')
    .map((line) => line.textContent);
}

function region(name: string, container: HTMLElement = document.body): HTMLElement {
  return within(container).getByRole('region', { name });
}

/** Every text that the screen shows, each element's own text apart, as a person reads them. */
function shownTexts(): string {
  const texts: string[] = [];
  screen.queryAllByText((content) => {
    texts.push(content);
    return false;
  });
  return texts.join(' ');
}

describe('SeparateParts', () => {
  it('[SUI-25] [CL-SUI-06] shows apart the cases recorded after tip-off, excluded, not measurable and pending, the cases with a provisional gap and the co-occurring ones', () => {
    render(<SeparateParts row={MIXED} plain {...DISPLAY} />);

    const parts = region('Counted apart');
    expect(
      [
        'Recorded after tip-off',
        'Excluded (doubtful case)',
        'Not measurable',
        'Awaiting game',
        'Cases with a provisional gap',
      ].map((term) => textOf(parts, term)),
    ).toStrictEqual(['1', '3', '2', '4', '7']);
    const paragraphs = within(parts).getAllByRole('paragraph');
    expect(paragraphs.map((line) => line.textContent)).toContain('Co-occurring5');
  });

  it('[SUI-17] [SUI-25] [CL-SUI-10] [CL-SUI-16] shows the three post-tip-off counts, each with the mean gap in the forecast direction of its cases, the first with its regrouping exits', () => {
    render(<SeparateParts row={MIXED} plain={false} {...DISPLAY} />);

    const touched = region('After tip-off');
    expect(linesOf(touched, 'Left the counts')).toStrictEqual([
      '2',
      '1 grouped into another case after tip-off',
      'Mean gap in forecast direction−0.10',
      'Rangefrom −1.51 to +1.31',
      '2 cases with a gap',
    ]);
    expect(linesOf(touched, 'Entered the counts')).toStrictEqual([
      '1',
      'Mean gap in forecast direction+0.30',
      'Rangefrom −1.70 to +2.30',
      '1 case with a gap',
    ]);
    expect(linesOf(touched, 'Measured game changed')).toStrictEqual(['1']);
  });

  it('[SUI-25] [CL-SUI-08] [CL-SUI-15] [SEN-39] shows the late-forecast cases with the figures of a testing set and their own assessment, under the minimum here', () => {
    render(<SeparateParts row={MIXED} plain {...DISPLAY} />);

    const late = region('Late forecast');
    expect(region('Assessment', late)).toHaveTextContent(
      /^Assessmenttoo few tracked cases to conclude \(3 of 10\)$/u,
    );
    const categories = region('Category', late);
    expect(
      ['Confirmed', 'Refuted', 'Neutral', 'No forecast'].map((term) => textOf(categories, term)),
    ).toStrictEqual([
      '3 of 3, 1.2 expected by chance',
      '0 of 3, 1.2 expected by chance',
      '0 of 3, 0.6 expected by chance',
      '0',
    ]);
    expect(late).toHaveTextContent(
      'Mean gap in forecast direction+1.00Rangefrom −0.15 to +2.153 cases with a gapAnnounced gap+1.00',
    );
    expect(late).toHaveTextContent(
      'Tracked caseMean gap+1.00increaseRangefrom −0.15 to +2.153 valid cases',
    );
    expect(within(late).queryByText('Historical case')).not.toBeInTheDocument();
  });

  it('[IHM-15] [CL-IHM-26] opens the definitions of the terms it shows first, and leaves plain those that the testing set defined above it', () => {
    render(<SeparateParts row={MIXED} plain={false} {...DISPLAY} />);

    // The testing set of MIXED shows the assessment, the categories and, beside its historical
    // case, the range, but no mean gap of tracked cases: the late part defines the tracked case.
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toStrictEqual([
      'Late forecast',
      'Tracked case',
      'Co-occurring',
    ]);
    expect(screen.getByRole('button', { name: 'Late forecast' })).toHaveAttribute(
      'popovertarget',
      screen.getByText(definition('lateForecast').text).id,
    );
    expect(
      within(region('Late forecast')).getByRole('button', { name: 'Tracked case' }),
    ).toHaveAttribute('popovertarget', screen.getByText(definition('trackedCase').text).id);
  });

  it('[IHM-15] [CL-IHM-26] writes every term plain when the row is not the first on the screen', () => {
    render(<SeparateParts row={MIXED} plain {...DISPLAY} />);

    expect(screen.queryAllByRole('button')).toStrictEqual([]);
    expect(
      screen.getAllByRole('heading').map((heading) => [heading.tagName, heading.textContent]),
    ).toStrictEqual([
      ['H3', 'Counted apart'],
      ['H4', 'Late forecast'],
      ['H5', 'Assessment'],
      ['H5', 'Category'],
      ['H4', 'After tip-off'],
    ]);
  });

  it('[IHM-15] [CL-IHM-26] defines the range in the late-forecast part and not again at a later post-tip-off gap', () => {
    // No historical case and no case in the testing set: the late part shows the first gap.
    const row = overallRow(
      [
        ...casesOf(1, 2, (caseId) =>
          trackedCase(caseId, { outcome: measured(1, 'provisional'), frozenForecast: LATE }),
        ),
        trackedCase(3, {
          outcome: measured(-0.8),
          decisions: [{ effect: 'exit', decidedAt: AFTER, replacedGameStartAt: null }],
        }),
      ],
      [],
      [],
    );
    render(<SeparateParts row={row} plain={false} {...DISPLAY} />);

    expect(screen.getAllByRole('button').map((button) => button.textContent)).toStrictEqual([
      'Late forecast',
      'Range',
      'Tracked case',
      'Co-occurring',
    ]);
    expect(within(region('Late forecast')).getByRole('button', { name: 'Range' })).toHaveAttribute(
      'popovertarget',
      screen.getByText(definition('plausibleRange').text).id,
    );
  });

  it('[IHM-15] [CL-IHM-26] writes the range of a post-tip-off gap plain when the row is not the first on the screen', () => {
    // No part above the post-tip-off counts shows a gap, but a row above this one defined the range.
    const row = overallRow(
      [
        trackedCase(1, {
          outcome: measured(-0.8),
          decisions: [{ effect: 'exit', decidedAt: AFTER, replacedGameStartAt: null }],
        }),
      ],
      [],
      [],
    );
    render(<SeparateParts row={row} plain {...DISPLAY} />);

    expect(linesOf(region('After tip-off'), 'Left the counts')).toContainEqual(
      expect.stringMatching(/^Range/u),
    );
    expect(screen.queryAllByRole('button')).toStrictEqual([]);
  });

  it('[IHM-15] [CL-IHM-26] defines the range at the first post-tip-off gap only, and writes the next one plain', () => {
    // No historical case, no case in the testing set and none in the late part.
    const row = overallRow(
      [
        trackedCase(1, {
          outcome: measured(-0.8),
          decisions: [{ effect: 'exit', decidedAt: AFTER, replacedGameStartAt: null }],
        }),
        trackedCase(2, {
          outcome: measured(0.3),
          decisions: [{ effect: 'entry', decidedAt: AFTER, replacedGameStartAt: null }],
        }),
      ],
      [],
      [],
    );
    render(<SeparateParts row={row} plain={false} {...DISPLAY} />);

    expect(screen.getAllByRole('button').map((button) => button.textContent)).toStrictEqual([
      'Late forecast',
      'Co-occurring',
      'Range',
    ]);
    const touched = region('After tip-off');
    expect(
      within(valueOf(touched, 'Left the counts')).getByRole('button', { name: 'Range' }),
    ).toHaveAttribute('popovertarget', screen.getByText(definition('plausibleRange').text).id);
    expect(
      within(valueOf(touched, 'Entered the counts')).queryByRole('button'),
    ).not.toBeInTheDocument();
  });

  it('[IHM-35] [IHM-50] passes the WCAG 2.2 AA rules and holds no betting word', async () => {
    const { container } = render(<SeparateParts row={MIXED} plain={false} {...DISPLAY} />);

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    expect(() => {
      assertNoBettingWords(shownTexts());
    }).not.toThrow();
  });
});
