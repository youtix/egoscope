import { render, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { definition } from '@/lib/wording';

import { CaseCriteria, CaseFlags } from './case-block-criteria';

import type { CaseCriterion, CaseDetail } from '@/lib/sensitivity';

// A measured case that met no criterion, every criterion evaluable, with no flag.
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

// A playoff game that eliminates one of the two teams, and one of unknown outcome.
const ELIMINATION: CaseCriterion = {
  criterion: 'unusual_stakes',
  condition: 'calculated',
  triggeringValues: { phase: 'playoffs', isEliminationGame: true },
};
const PLAYOFF_GAME: CaseCriterion = {
  criterion: 'unusual_stakes',
  condition: 'calculated',
  triggeringValues: { phase: 'playoffs', isEliminationGame: null },
};
// An opponent judged on his final record of the previous season.
const PREVIOUS_SEASON: CaseCriterion = {
  criterion: 'opponent_strength',
  condition: null,
  triggeringValues: { wins: 1, losses: 1, isPreviousSeason: true },
};
const EJECTIONS =
  'The stats source does not report ejections, so an ejection is flagged only if you notice it.';
const CO_OCCURRING: CaseCriterion = {
  criterion: 'co_occurring',
  condition: null,
  triggeringValues: { coOccurringTypeIds: ['birthday'] },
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

/** The criteria of `detail`, rendered as the block renders them, with `types` for the co-occurring one. */
const criteriaOf = (detail: CaseDetail, types: readonly string[] = []) =>
  render(<CaseCriteria detail={detail} coOccurringTypes={types} />).container;

describe('the criteria and flags of a case', () => {
  it('[SEN-14] [SEN-15] writes a playoff game by whether it eliminates a team, the previous season record, and the criteria not evaluable', () => {
    const elimination = criteriaOf({
      ...MEASURED,
      criteria: [ELIMINATION],
      opponentStrengthNotEvaluable: true,
      stakesNotEvaluable: true,
    });
    const previousSeason = criteriaOf({ ...MEASURED, criteria: [PLAYOFF_GAME, PREVIOUS_SEASON] });

    expect(factsOf(elimination)).toStrictEqual([
      ['Unusual stakes', 'CalculatedA playoff game that eliminates one of the two teams'],
      ['Opponent strength', 'Not evaluable'],
      ['Unusual stakes', 'Not evaluable'],
    ]);
    expect(factsOf(previousSeason)).toStrictEqual([
      ['Unusual stakes', 'CalculatedA playoff game'],
      ['Opponent strength', "The opponent's final record last season: 1 win, 1 loss"],
    ]);
  });

  it('[IHM-15] [SEN-06] names the co-occurring criterion by the glossary term that opens its definition', () => {
    const view = criteriaOf({ ...MEASURED, criteria: [CO_OCCURRING] }, ["Player's birthday"]);

    expect(factsOf(view)).toStrictEqual([
      ['Co-occurring', "Same game as a case of Player's birthday"],
    ]);
    expect(within(view).getByRole('button', { name: 'Co-occurring' })).toHaveAttribute(
      'popovertarget',
      within(view).getByText(definition('coOccurringCase').text).id,
    );
  });

  it('[SEN-16] [CL-SEN-11] shows no list for a case without flags or mentions, only the statement on ejections', () => {
    const view = render(<CaseFlags detail={MEASURED} coOccurringTypes={[]} />).container;

    expect(within(view).queryByRole('list')).not.toBeInTheDocument();
    expect(within(view).getByText(EJECTIONS)).toBeVisible();
  });
});
