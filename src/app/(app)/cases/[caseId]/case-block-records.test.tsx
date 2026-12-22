import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { CaseDecisions, CaseHistory } from './case-block-records';

import type { CaseDecisionItem, CaseHistoryItem } from '@/lib/sensitivity';

const ZONE = 'Europe/Paris';
// Friday 20 November 2026, 09:15 Paris time, and an hour before.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const MEASURED_GAME_ID = 5;
// Game A, tipped off at 19:30 in New York on Tuesday 17 November 2026, and game B, tipped
// off at 19:00 there on Friday 20 November.
const GAME_A = {
  id: MEASURED_GAME_ID,
  scheduledStartAt: toEpochMs(Date.UTC(2026, 10, 18, 0, 30)),
  isStartTimeTbd: false,
};
const GAME_B = {
  id: MEASURED_GAME_ID + 1,
  scheduledStartAt: toEpochMs(Date.UTC(2026, 10, 21, 0, 0)),
  isStartTimeTbd: false,
};

const MEASURED_GAME_DEFINITION = 'The first game the player played after the event became public.';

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
    measuredGame: null,
    normalizedGap: null,
    gapStatus: null,
    cause: 'new_cases',
  },
  {
    recordedAt: AT,
    status: 'measured',
    statusReason: null,
    measuredGame: GAME_A,
    normalizedGap: 0.5,
    gapStatus: 'final',
    cause: 'stats_correction',
  },
];

/** A history entry `minutes` after the first instant, with no reason and no gap, recalculated. */
function entryOf(
  minutes: number,
  status: CaseHistoryItem['status'],
  measuredGame: CaseHistoryItem['measuredGame'],
): CaseHistoryItem {
  return {
    recordedAt: toEpochMs(AT + minutes * MINUTE_MS),
    status,
    statusReason: null,
    measuredGame,
    normalizedGap: null,
    gapStatus: null,
    cause: 'recalculation',
  };
}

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
    const history = render(
      <CaseHistory history={HISTORY} measuredGame={GAME_A} zone={ZONE} />,
    ).container;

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
      [
        'Fri 20 Nov 2026, 09:15',
        'Measured+0.50 FinalMeasured game Wednesday 18 November 2026, 01:30 Paris time — Tuesday evening in the USCause Statistics correction',
      ],
    ]);
  });

  it('[SEN-07] [SEN-37] [CL-SEN-12] shows the measured game on the first entry and on an entry whose game changed, and says when an entry has lost its game', () => {
    const history = [
      entryOf(0, 'measured', GAME_A),
      entryOf(1, 'excluded', { ...GAME_A }),
      entryOf(2, 'measured', GAME_B),
      entryOf(3, 'awaiting_game', null),
      entryOf(4, 'awaiting_game', null),
    ];

    expect(
      factsOf(
        render(<CaseHistory history={history} measuredGame={GAME_B} zone={ZONE} />).container,
      ),
    ).toStrictEqual([
      [
        'Fri 20 Nov 2026, 09:15',
        'MeasuredMeasured game Wednesday 18 November 2026, 01:30 Paris time — Tuesday evening in the USCause Recalculation',
      ],
      ['Fri 20 Nov 2026, 09:16', 'Excluded (doubtful case)Cause Recalculation'],
      [
        'Fri 20 Nov 2026, 09:17',
        'MeasuredMeasured game Saturday 21 November 2026, 01:00 Paris time — Friday evening in the USCause Recalculation',
      ],
      ['Fri 20 Nov 2026, 09:18', 'Awaiting gameNo measured gameCause Recalculation'],
      ['Fri 20 Nov 2026, 09:19', 'Awaiting gameCause Recalculation'],
    ]);
  });

  it('[SEN-07] [CL-SEN-12] shows no game on a first entry that has none, and the game of two entries that differ only by it, each under a key of its own', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const history = [
      entryOf(0, 'measured', null),
      entryOf(0, 'measured', GAME_A),
      entryOf(0, 'measured', GAME_B),
    ];

    expect(
      factsOf(
        render(<CaseHistory history={history} measuredGame={GAME_B} zone={ZONE} />).container,
      ),
    ).toStrictEqual([
      ['Fri 20 Nov 2026, 09:15', 'MeasuredCause Recalculation'],
      [
        'Fri 20 Nov 2026, 09:15',
        'MeasuredMeasured game Wednesday 18 November 2026, 01:30 Paris time — Tuesday evening in the USCause Recalculation',
      ],
      [
        'Fri 20 Nov 2026, 09:15',
        'MeasuredMeasured game Saturday 21 November 2026, 01:00 Paris time — Friday evening in the USCause Recalculation',
      ],
    ]);
    expect(consoleError).not.toHaveBeenCalled();
  });

  describe('the first label of the term "measured game"', () => {
    // A history that names game A, then game B, then loses its game.
    const history = [
      entryOf(0, 'awaiting_game', null),
      entryOf(1, 'measured', GAME_A),
      entryOf(2, 'measured', GAME_B),
      entryOf(3, 'awaiting_game', null),
    ];

    it('[IHM-15] [CL-IHM-26] opens its definition on the first line that names a game, when the summary shows none, and is plain on the next', () => {
      const view = render(<CaseHistory history={history} measuredGame={null} zone={ZONE} />);

      const values = within(view.container).getAllByRole('definition');
      const term = screen.getByRole('button', { name: 'Measured game' });
      expect(values[1]).toContainElement(term);
      expect(term).toHaveAttribute(
        'popovertarget',
        screen.getByText(MEASURED_GAME_DEFINITION, { exact: true }).id,
      );
      expect(values[2]).toHaveTextContent(
        'MeasuredMeasured game Saturday 21 November 2026, 01:00 Paris time — Friday evening in the USCause Recalculation',
      );
      expect(screen.getAllByRole('button')).toHaveLength(1);
    });

    it('[IHM-15] [CL-IHM-26] is plain on every line when the summary shows the measured game of the case', () => {
      render(<CaseHistory history={history} measuredGame={GAME_B} zone={ZONE} />);

      expect(screen.getAllByText('Measured game', { exact: true })).toHaveLength(2);
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
      expect(screen.queryByText(MEASURED_GAME_DEFINITION)).not.toBeInTheDocument();
    });
  });
});
