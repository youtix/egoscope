import { render, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { CaseDecisions, CaseHistory } from './case-block-records';

import type { CaseDecisionItem, CaseHistoryItem } from '@/lib/sensitivity';

const ZONE = 'Europe/Paris';
// Friday 20 November 2026, 09:15 Paris time, and an hour before.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
const HOUR_MS = 3_600_000;
const MEASURED_GAME_ID = 5;

const DECISIONS: readonly CaseDecisionItem[] = [
  {
    decidedAt: toEpochMs(AT - HOUR_MS),
    kind: 'exclude',
    exclusionReason: 'other_confounding_factor',
    reinstatementReason: null,
    comment: 'A family matter that week.',
    previousStatus: 'measured',
    measuredGameId: MEASURED_GAME_ID,
  },
  {
    decidedAt: AT,
    kind: 'reinstate',
    exclusionReason: null,
    reinstatementReason: 'incorrect_context_indication',
    comment: null,
    previousStatus: 'excluded',
    measuredGameId: MEASURED_GAME_ID,
  },
];

const HISTORY: readonly CaseHistoryItem[] = [
  {
    recordedAt: toEpochMs(AT - HOUR_MS),
    status: 'awaiting_game',
    statusReason: 'statistics_pending',
    measuredGameId: null,
    normalizedGap: null,
    gapStatus: null,
    cause: 'new_cases',
  },
  {
    recordedAt: AT,
    status: 'measured',
    statusReason: null,
    measuredGameId: MEASURED_GAME_ID,
    normalizedGap: 0.5,
    gapStatus: 'final',
    cause: 'stats_correction',
  },
];

/** The facts of `view` in their order, each as its label and the text of its value. */
function factsOf(view: HTMLElement): readonly (readonly [string, string])[] {
  const values = within(view).queryAllByRole('definition');
  return within(view)
    .queryAllByRole('term')
    .map((term, index) => [term.textContent, values[index]?.textContent ?? ''] as const);
}

describe('the records of a case', () => {
  it('[SEN-17] [SEN-18] shows the manual decisions with their date, reason, comment and the status they found, and the case history with its causes', () => {
    const decisions = render(<CaseDecisions decisions={DECISIONS} zone={ZONE} />).container;
    const history = render(<CaseHistory history={HISTORY} zone={ZONE} />).container;

    expect(factsOf(decisions)).toStrictEqual([
      [
        'Fri 20 Nov 2026, 08:15',
        'ExcludeOther confounding factorComment A family matter that week.Status before the decision: Measured',
      ],
      [
        'Fri 20 Nov 2026, 09:15',
        'ReinstateIncorrect context indicationStatus before the decision: Excluded (doubtful case)',
      ],
    ]);
    expect(factsOf(history)).toStrictEqual([
      ['Fri 20 Nov 2026, 08:15', 'Awaiting gameStatistics pendingCause New cases'],
      ['Fri 20 Nov 2026, 09:15', 'Measured+0.50 FinalCause Statistics correction'],
    ]);
  });
});
