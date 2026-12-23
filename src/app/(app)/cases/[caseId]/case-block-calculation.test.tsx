import { render, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { CaseCalculation } from './case-block-calculation';

import type { CaseDetail } from '@/lib/sensitivity';

// A measured case whose minutes are exact and whose baseline is full.
const MEASURED: CaseDetail = {
  id: 1,
  playerId: '00000000-0000-4000-8000-000000000001',
  eventTypeId: 'media-storm',
  origin: 'historical',
  status: 'measured',
  statusReason: null,
  criteria: [],
  events: [],
  referenceInstantAt: null,
  referenceInstantOrigin: 'date_only',
  measuredGame: null,
  minutes: 30,
  performanceIndex: 0.612,
  baseline: {
    season: '2024-25',
    phase: 'regular_season',
    gameCount: 41,
    mean: 0.512,
    standardDeviation: 0.184,
    status: 'final',
    isPartial: false,
  },
  normalizedGap: 0.543,
  gapStatus: 'final',
  measuredGameScore: 18.2,
  hasRoundedMinutes: false,
  playingTimeThresholdMinutes: 17.5,
  teamGamesMissedBefore: null,
  opponentStrengthNotEvaluable: false,
  stakesNotEvaluable: false,
  isCoOccurring: false,
  coOccurringTypeIds: [],
  reviewFlags: [],
  decisions: [],
  history: [],
  rowVersion: 1,
  possibleDecision: 'exclude',
};

// The baseline of a case whose baseline is still building, or too short.
const NO_BASELINE: CaseDetail['baseline'] = {
  season: null,
  phase: null,
  gameCount: null,
  mean: null,
  standardDeviation: null,
  status: null,
  isPartial: null,
};

/**
 * The facts of `view` in their order, each as its label, the glossary term's own when it
 * is one, and the text of its value.
 */
function factsOf(view: HTMLElement): readonly (readonly [string, string])[] {
  const values = within(view).queryAllByRole('definition');
  return within(view)
    .queryAllByRole('term')
    .map(
      (term, index) =>
        [
          within(term).queryByRole('button')?.textContent ?? term.textContent,
          values[index]?.textContent ?? '',
        ] as const,
    );
}

/** The calculation of `detail`, rendered as the block renders it. */
const calculationOf = (detail: CaseDetail) => render(<CaseCalculation detail={detail} />).container;

describe('the calculation of a case', () => {
  it('[IHM-52] [SEN-09] [STA-12] shows exact minutes and a full baseline without "rounded minutes" or "partial"', () => {
    expect(factsOf(calculationOf(MEASURED))).toStrictEqual([
      ['Gap', '+0.54Final'],
      ['Index', '0.612'],
      ['Game Score', '18.2'],
      ['MIN', '30'],
      ['Playing-time threshold', '17.5'],
      ['Season', '2024-25'],
      ['Baseline', 'Regular season41 games'],
      ['Mean', '0.512'],
      ['SD', '0.184'],
      ['Status', 'Final'],
    ]);
  });

  it('[IHM-52] [SEN-07] [STA-16] shows the numbers of a case whose baseline is not built, and no baseline heading', () => {
    const building = { ...MEASURED, normalizedGap: null, gapStatus: null, baseline: NO_BASELINE };
    const view = calculationOf(building);

    expect(factsOf(view)).toStrictEqual([
      ['Index', '0.612'],
      ['Game Score', '18.2'],
      ['MIN', '30'],
      ['Playing-time threshold', '17.5'],
    ]);
    expect(within(view).queryByRole('button', { name: 'Season baseline' })).not.toBeInTheDocument();
  });

  it('[SEN-07] shows nothing for a case that reached no calculation', () => {
    const awaiting = {
      ...MEASURED,
      minutes: null,
      performanceIndex: null,
      measuredGameScore: null,
      playingTimeThresholdMinutes: null,
      normalizedGap: null,
      gapStatus: null,
      baseline: NO_BASELINE,
    };
    expect(calculationOf(awaiting)).toBeEmptyDOMElement();
  });
});
