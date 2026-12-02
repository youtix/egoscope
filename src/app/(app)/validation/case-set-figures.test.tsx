import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { validationRows } from '@/lib/stats-engine';
import engineParams from '@data/fixtures/stats-engine/engine-params.json';

import { assessmentText, CaseSetFigures } from './case-set-figures';

import type { EngineParams, ValidationRow } from '@/lib/stats-engine';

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
const MINIMUM = PARAMS.tracking.minTrackedCasesForAssessment;

/** The overall row of a table without any case, as the engine computes it. */
function emptyOverallRow(): ValidationRow {
  const [overall] = validationRows(
    { eventTypes: [], players: [], trackedCases: [], regroupingExits: [], historicalCases: [] },
    PARAMS,
  );
  if (overall === undefined) {
    throw new Error('The table has no row.');
  }
  return overall;
}

describe('assessmentText', () => {
  it('[SUI-26] [SUI-27] writes each assessment as glossary section 7.2 does, and below the minimum the sentence that stands in its place', () => {
    expect([
      assessmentText('confirmed', MINIMUM),
      assessmentText('confirmed_weaker_than_announced', MINIMUM),
      assessmentText('refuted', MINIMUM),
      assessmentText('undecided', MINIMUM),
      assessmentText({ tooFew: 4 }, MINIMUM),
      assessmentText({ tooFew: 1 }, 12),
    ]).toStrictEqual([
      'confirmed',
      'confirmed, weaker effect than announced',
      'refuted',
      'undecided',
      'too few tracked cases to conclude (4 of 10)',
      'too few tracked cases to conclude (1 of 12)',
    ]);
  });
});

describe('CaseSetFigures', () => {
  it('[IHM-35] [SUI-24] heads its groups at the level it is given, and leaves out the gaps of a set without a case', () => {
    render(
      <CaseSetFigures
        values={emptyOverallRow()}
        historicalMeanGap={null}
        level="h5"
        plain
        countsBelowCases={PARAMS.sensitivity.countsBelowCases}
        minTrackedCasesForAssessment={MINIMUM}
      />,
    );

    expect(
      screen.getAllByRole('heading').map((heading) => [heading.tagName, heading.textContent]),
    ).toStrictEqual([
      ['H5', 'Assessment'],
      ['H5', 'Category'],
    ]);
    expect(screen.queryByText(/Mean gap/u)).not.toBeInTheDocument();
  });

  it('[IHM-35] passes the WCAG 2.2 AA rules with the definitions of its terms', async () => {
    const { container } = render(
      <CaseSetFigures
        values={emptyOverallRow()}
        historicalMeanGap={null}
        level="h3"
        plain={false}
        countsBelowCases={PARAMS.sensitivity.countsBelowCases}
        minTrackedCasesForAssessment={MINIMUM}
      />,
    );

    expect(screen.getByRole('heading', { level: 3, name: 'Assessment' })).toBeVisible();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
