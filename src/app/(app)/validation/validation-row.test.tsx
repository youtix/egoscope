import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { validationRows } from '@/lib/stats-engine';
import { assertNoBettingWords, definition } from '@/lib/wording';
import engineParams from '@data/fixtures/stats-engine/engine-params.json';

import { ValidationRowBlock } from './validation-row';

import type {
  EngineParams,
  TableForecast,
  TableHistoricalCase,
  TableTrackedCase,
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

// Parameters in force other than the registry's defaults, which the engine and the row share:
// a minimum of 8 tracked cases to assess a row (SUI-26) and percentages from 5 cases with a
// forecast on (SEN-39).
const TUNED_MINIMUM = 8;
const TUNED_COUNTS_BELOW_CASES = 5;
const TUNED_PARAMS: EngineParams = {
  ...PARAMS,
  tracking: { ...PARAMS.tracking, minTrackedCasesForAssessment: TUNED_MINIMUM },
  sensitivity: { ...PARAMS.sensitivity, countsBelowCases: TUNED_COUNTS_BELOW_CASES },
};
const TUNED_DISPLAY = {
  countsBelowCases: TUNED_COUNTS_BELOW_CASES,
  minTrackedCasesForAssessment: TUNED_MINIMUM,
};

// Invented identifiers and instants in milliseconds: every case is created at CREATED_AT,
// before its games, which start at START, and a decision taken after tip-off is taken at AFTER.
const PLAYER = 'player-a';
const TYPE = 'type-x';
const CREATED_AT = 1000;
const START = 10_000;
const AFTER = START + 500;
const NAME = 'Overall';

/** A forecast of an increase whose announced mean gap is `announcedMeanGap`, frozen or late. */
function forecastOf(
  announcedMeanGap: number,
  state: TableForecast['state'] = 'frozen',
): TableForecast {
  return {
    state,
    forecast: {
      source: 'player_profile',
      level: 'possible',
      direction: 'increase',
      announcedMeanGap,
      caseCount: 12,
      profileConfidence: 'medium',
    },
  };
}

const FROZEN = forecastOf(0.95);

/** A measured tracked case recorded in time, with the gap `normalizedGap`. */
function trackedCase(
  caseId: number,
  normalizedGap: number,
  frozenForecast: TableForecast | null = FROZEN,
): TableTrackedCase {
  return {
    caseId,
    playerId: PLAYER,
    eventTypeId: TYPE,
    createdAt: CREATED_AT,
    expectedGameStartAt: START,
    outcome: { status: 'measured', measuredGameStartAt: START, normalizedGap, gapStatus: 'final' },
    frozenForecast,
    isCoOccurring: false,
    decisions: [],
    allEventsDismissedAt: null,
  };
}

/** Cases with the gaps `gaps`, numbered from 1, against `frozenForecast`. */
function casesOf(
  gaps: readonly number[],
  frozenForecast: TableForecast | null = FROZEN,
): TableTrackedCase[] {
  return gaps.map((gap, index) => trackedCase(index + 1, gap, frozenForecast));
}

/** `count` copies of `gap`. */
function repeated(gap: number, count: number): number[] {
  return Array.from({ length: count }, () => gap);
}

/** The overall row of the tracked and historical cases, as the engine computes it with `params`. */
function overallRow(
  trackedCases: readonly TableTrackedCase[],
  historicalCases: readonly TableHistoricalCase[] = [],
  params: EngineParams = PARAMS,
): ValidationRow {
  const [overall] = validationRows(
    {
      eventTypes: [{ eventTypeId: TYPE, status: 'validated' }],
      players: [{ playerId: PLAYER, status: 'active' }],
      trackedCases,
      regroupingExits: [],
      historicalCases,
    },
    params,
  );
  if (overall?.scope !== 'overall') {
    throw new Error('The table has no overall row.');
  }
  return overall;
}

function historicalCase(caseId: number, normalizedGap: number): TableHistoricalCase {
  return {
    caseId,
    playerId: PLAYER,
    eventTypeId: TYPE,
    measuredGameScheduledStartAt: caseId,
    normalizedGap,
  };
}

// Twelve cases with a forecast, six confirmed (+1), four refuted (-1) and two neutral (0),
// against an announced gap of +0.95, so that the row is refuted; one case without a forecast
// (+0.5); three historical cases (+0.2, +0.4, +0.6).
const REFUTED_ROW = overallRow(
  [...casesOf([...repeated(1, 6), ...repeated(-1, 4), 0, 0]), trackedCase(13, 0.5, null)],
  [historicalCase(1, 0.2), historicalCase(2, 0.4), historicalCase(3, 0.6)],
);

/** Renders `row` with the parameters `display` and opens it by a click on its summary, as a person does. */
async function openRow(
  row: ValidationRow,
  isPlain: boolean,
  display: typeof DISPLAY = DISPLAY,
): Promise<void> {
  const user = userEvent.setup();
  render(<ValidationRowBlock row={row} name={NAME} plain={isPlain} {...display} />);
  await user.click(screen.getByText(/^Overall, assessment: /u));
}

/** The value that a definition list of `container` gives `term`. */
function textOf(container: HTMLElement, term: string): string | undefined {
  const index = within(container)
    .getAllByRole('term')
    .findIndex((item) => item.textContent === term);
  return within(container).getAllByRole('definition')[index]?.textContent;
}

/** The testing set's region named `name`, outside the separate parts. */
function testingRegion(name: string): HTMLElement {
  const [region] = screen.getAllByRole('region', { name });
  if (region === undefined) {
    throw new Error(`The row has no region ${name}.`);
  }
  return region;
}

const CATEGORIES = ['Confirmed', 'Refuted', 'Neutral', 'No forecast'];

/** Every text that the screen shows, each element's own text apart, as a person reads them. */
function shownTexts(): string {
  const texts: string[] = [];
  screen.queryAllByText((content) => {
    texts.push(content);
    return false;
  });
  return texts.join(' ');
}

describe('ValidationRowBlock', () => {
  it('[IHM-35] is a closed block whose summary gives the row and its assessment, and which opens by a click', async () => {
    const user = userEvent.setup();
    render(<ValidationRowBlock row={REFUTED_ROW} name={NAME} plain={false} {...DISPLAY} />);

    const summary = screen.getByText('Overall, assessment: refuted');
    expect(screen.getByRole('group')).not.toHaveAttribute('open');
    expect(screen.getByText('Counted apart')).not.toBeVisible();
    await user.click(summary);
    expect(screen.getByRole('group')).toHaveAttribute('open');
    expect(screen.getByText('Counted apart')).toBeVisible();
  });

  it('[SUI-24] [CL-SUI-15] [SEN-39] writes each category count beside its chance-expected count with one decimal, as two counts below 20 cases', async () => {
    await openRow(REFUTED_ROW, true);

    const categories = testingRegion('Category');
    expect(CATEGORIES.map((term) => textOf(categories, term))).toStrictEqual([
      '6 of 12, 4.8 expected by chance',
      '4 of 12, 4.8 expected by chance',
      '2 of 12, 2.4 expected by chance',
      '1',
    ]);
  });

  it('[SEN-39] [CL-SEN-21] [CL-SUI-15] adds the percentage of each category from 20 cases with a forecast on', async () => {
    const row = overallRow(casesOf([...repeated(1, 10), ...repeated(-1, 6), ...repeated(0, 4)]));
    await openRow(row, true);

    const categories = testingRegion('Category');
    expect(CATEGORIES.map((term) => textOf(categories, term))).toStrictEqual([
      '10 of 20 (50%), 8.0 expected by chance',
      '6 of 20 (30%), 8.0 expected by chance',
      '4 of 20 (20%), 3.9 expected by chance',
      '0',
    ]);
  });

  it('[SEN-39] [CL-SUI-15] still writes two counts without a percentage at 19 cases with a forecast', async () => {
    const row = overallRow(casesOf([...repeated(1, 10), ...repeated(-1, 6), ...repeated(0, 3)]));
    await openRow(row, true);

    const categories = testingRegion('Category');
    expect(CATEGORIES.map((term) => textOf(categories, term))).toStrictEqual([
      '10 of 19, 7.6 expected by chance',
      '6 of 19, 7.6 expected by chance',
      '3 of 19, 3.8 expected by chance',
      '0',
    ]);
  });

  it('[SUI-26] [SEN-39] writes the minimum and the case threshold in force, not their defaults', async () => {
    const row = overallRow(casesOf(repeated(1, 7)), [], TUNED_PARAMS);
    await openRow(row, true, TUNED_DISPLAY);

    expect(
      screen.getByText('Overall, assessment: too few tracked cases to conclude (7 of 8)'),
    ).toBeVisible();
    expect(testingRegion('Assessment')).toHaveTextContent(
      /^Assessmenttoo few tracked cases to conclude \(7 of 8\)$/u,
    );
    const categories = testingRegion('Category');
    expect(CATEGORIES.map((term) => textOf(categories, term))).toStrictEqual([
      '7 of 7 (100%), 2.8 expected by chance',
      '0 of 7 (0%), 2.8 expected by chance',
      '0 of 7 (0%), 1.4 expected by chance',
      '0',
    ]);
  });

  it('[SUI-24] [SEN-22] shows the mean gap in the forecast direction with its cases and range, the announced gap, and the testing cases beside the historical cases of the row', async () => {
    await openRow(REFUTED_ROW, true);

    const block = screen.getByRole('group');
    expect(block).toHaveTextContent(
      'Mean gap in forecast direction+0.17Rangefrom −0.41 to +0.7412 cases with a gapAnnounced gap+0.95',
    );
    expect(block).toHaveTextContent(
      'Tracked caseMean gap+0.19increaseRangefrom −0.36 to +0.7513 valid cases',
    );
    expect(block).toHaveTextContent(
      'Historical caseMean gap+0.40increaseRangefrom −0.75 to +1.553 valid cases',
    );
  });

  it('[SUI-26] [SUI-27] [CL-SUI-07] writes each of the four assessments, and below the minimum the sentence that stands in their place', () => {
    const rows = [
      overallRow(casesOf(repeated(1, 10))),
      overallRow(casesOf(repeated(1, 10), forecastOf(2))),
      overallRow(casesOf(repeated(0, 10))),
      overallRow(casesOf(repeated(0, 10), forecastOf(0.3))),
      overallRow(casesOf(repeated(1, 9))),
    ];
    const summaries = rows.map((row) => {
      const { unmount } = render(<ValidationRowBlock row={row} name={NAME} plain {...DISPLAY} />);
      const text = screen.getByText(/^Overall, assessment: /u).textContent;
      unmount();
      return text;
    });

    expect(summaries).toStrictEqual([
      'Overall, assessment: confirmed',
      'Overall, assessment: confirmed, weaker effect than announced',
      'Overall, assessment: refuted',
      'Overall, assessment: undecided',
      'Overall, assessment: too few tracked cases to conclude (9 of 10)',
    ]);
  });

  it('[SUI-22] [SUI-27] [IHM-50] keeps confirmed as a case category apart from confirmed as the row assessment, each under its own label', async () => {
    const confirmedRow = overallRow(casesOf(repeated(1, 10)));
    await openRow(confirmedRow, true);

    const assessment = testingRegion('Assessment');
    const categories = testingRegion('Category');
    expect(assessment).toHaveTextContent(/^Assessmentconfirmed$/u);
    expect(textOf(categories, 'Confirmed')).toBe('10 of 10, 4.0 expected by chance');
    expect(within(categories).queryByText('confirmed')).not.toBeInTheDocument();
    expect(within(assessment).queryByText('Confirmed')).not.toBeInTheDocument();
  });

  it('[SUI-25] [CL-SUI-08] assesses the late-forecast cases apart from the testing set, at the same minimum', async () => {
    const lateOnly = overallRow(casesOf(repeated(1, 10), forecastOf(1, 'late')));
    await openRow(lateOnly, true);

    expect(
      screen.getByText('Overall, assessment: too few tracked cases to conclude (0 of 10)'),
    ).toBeVisible();
    expect(testingRegion('Assessment')).toHaveTextContent(
      /^Assessmenttoo few tracked cases to conclude \(0 of 10\)$/u,
    );
    const late = screen.getByRole('region', { name: 'Late forecast' });
    expect(within(late).getByRole('region', { name: 'Assessment' })).toHaveTextContent(
      /^Assessmentconfirmed$/u,
    );
  });

  it('[IHM-15] [CL-IHM-26] opens the definition of the first label of each term in the row, and of no later one', async () => {
    await openRow(REFUTED_ROW, false);

    expect(screen.getAllByRole('button').map((button) => button.textContent)).toStrictEqual([
      'Assessment',
      'Category',
      'Range',
      'Tracked case',
      'Historical case',
      'Late forecast',
      'Co-occurring',
    ]);
    expect(screen.getByRole('button', { name: 'Assessment' })).toHaveAttribute(
      'popovertarget',
      screen.getByText(definition('assessment').text).id,
    );
  });

  it('[IHM-15] [CL-IHM-26] gives the definition of the range to the first gap that the testing set shows', async () => {
    const noForecastRow = overallRow(casesOf([0.5, 0.5, 0.5], null));
    await openRow(noForecastRow, false);

    expect(screen.getAllByRole('button', { name: 'Range' })).toHaveLength(1);
    expect(screen.queryByText('Mean gap in forecast direction')).not.toBeInTheDocument();
  });

  it('[IHM-15] [CL-IHM-26] defines the tracked case and the range in the late-forecast part when the testing set shows neither', async () => {
    const lateOnly = overallRow(casesOf([1, 1], forecastOf(1, 'late')));
    await openRow(lateOnly, false);

    expect(screen.getAllByRole('button').map((button) => button.textContent)).toStrictEqual([
      'Assessment',
      'Category',
      'Late forecast',
      'Range',
      'Tracked case',
      'Co-occurring',
    ]);
    const late = screen.getByRole('region', { name: 'Late forecast' });
    expect(within(late).getByRole('button', { name: 'Tracked case' })).toHaveAttribute(
      'popovertarget',
      screen.getByText(definition('trackedCase').text).id,
    );
  });

  it('[IHM-15] [CL-IHM-26] defines the range at the first post-tip-off gap when no part above it shows one', async () => {
    const leftAfterTipOff = overallRow([
      {
        ...trackedCase(1, -0.8),
        decisions: [{ effect: 'exit', decidedAt: AFTER, replacedGameStartAt: null }],
      },
    ]);
    await openRow(leftAfterTipOff, false);

    expect(screen.getAllByRole('button').map((button) => button.textContent)).toStrictEqual([
      'Assessment',
      'Category',
      'Late forecast',
      'Co-occurring',
      'Range',
    ]);
    const touched = screen.getByRole('region', { name: 'After tip-off' });
    expect(within(touched).getByRole('button', { name: 'Range' })).toHaveAttribute(
      'popovertarget',
      screen.getByText(definition('plausibleRange').text).id,
    );
  });

  it('[IHM-15] [CL-IHM-26] writes every term plain in a row after the first on the screen', async () => {
    await openRow(REFUTED_ROW, true);

    expect(screen.queryAllByRole('button')).toStrictEqual([]);
  });

  it('[IHM-35] shows what the screen adds to a row once it is open, after its separate parts', async () => {
    render(
      <ValidationRowBlock row={REFUTED_ROW} name={NAME} plain {...DISPLAY}>
        <p>Added by the screen</p>
      </ValidationRowBlock>,
    );
    const added = screen.getByText('Added by the screen');

    expect(added).not.toBeVisible();
    await userEvent.setup().click(screen.getByText('Overall, assessment: refuted'));

    expect(added).toBeVisible();
    const separateParts = screen.getByRole('region', { name: 'Counted apart' });
    expect(separateParts.compareDocumentPosition(added)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('[IHM-35] [IHM-50] passes the WCAG 2.2 AA rules, closed and open, and holds no betting word', async () => {
    const user = userEvent.setup();
    const { container } = render(
      <ValidationRowBlock row={REFUTED_ROW} name={NAME} plain={false} {...DISPLAY} />,
    );

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    await user.click(screen.getByText('Overall, assessment: refuted'));
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    expect(() => {
      assertNoBettingWords(shownTexts());
    }).not.toThrow();
  });
});
