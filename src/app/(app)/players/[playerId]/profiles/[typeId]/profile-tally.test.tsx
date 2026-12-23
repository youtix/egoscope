import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { assertNoBettingWords } from '@/lib/wording';

import { ProfileTally } from './profile-tally';

import type { CalculationValues } from '@/lib/sensitivity';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

// Seventeen events of thirteen cases, four grouped into a case: one awaiting its game, seven
// valid, three excluded, one of them by the owner, and two not measurable; five co-occurring
// and six whose gap is provisional. Every count differs, so that no fact shows another's.
const TALLY: CalculationValues['tally'] = {
  eventCount: 17,
  caseCount: 13,
  groupedEventCount: 4,
  awaitingCount: 1,
  validCount: 7,
  excludedCount: 3,
  manuallyExcludedCount: 1,
  notMeasurableCount: 2,
  coOccurringCount: 5,
  provisionalGapCount: 6,
  historicalValidCount: 7,
  trackedValidCount: 0,
  lowResearchConfidenceCount: 0,
  aboveZeroCount: 5,
  belowZeroCount: 2,
};
const REASONS: CalculationValues['reasons'] = {
  awaitingGame: Object.fromEntries([['game_not_played_yet', 1]]),
  notMeasurable: Object.fromEntries([['box_score_suspect', 2]]),
  excluded: Object.fromEntries([
    ['manual', 1],
    ['unusual_stakes', 2],
  ]),
};

/** The label of a fact: its term's button when it opens a definition, its text otherwise. */
const labelOf = (term: HTMLElement): string =>
  within(term).queryByRole('button')?.textContent ?? term.textContent;

/** The labels of the facts of the screen, in their order. */
const labels = (): readonly string[] => screen.getAllByRole('term').map((term) => labelOf(term));

/** The value of the fact labeled `label`, as it shows. */
function valueOf(label: string): HTMLElement | undefined {
  const index = labels().indexOf(label);
  return screen.getAllByRole('definition')[index];
}

/** The text of the fact labeled `label`, or null without that fact. */
const factOf = (label: string): string | null => valueOf(label)?.textContent ?? null;

/** The reasons that the fact labeled `label` lists, each with its count. */
function reasonsOf(label: string): readonly string[] {
  const value = valueOf(label);
  return value === undefined
    ? []
    : within(value)
        .queryAllByRole('listitem')
        .map((item) => item.textContent);
}

/** Expects the tally as it shows to break no WCAG 2.2 A or AA rule and to hold no betting word (IHM-50, SEN-42). */
async function expectSoundTally(): Promise<void> {
  const results = await axe.run(document.body, WCAG_22_AA);
  expect(results.violations).toStrictEqual([]);
  expect(() => {
    assertNoBettingWords(document.body.textContent);
  }).not.toThrow();
}

describe('ProfileTally', () => {
  it('[SEN-20] [SEN-32] [IHM-48] counts the events and the cases, each case under its state with its reasons', async () => {
    render(<ProfileTally values={{ tally: TALLY, reasons: REASONS, exits: {} }} />);

    expect(labels()).toStrictEqual([
      'Events',
      'Cases',
      'Grouped events',
      'Awaiting game',
      'Valid cases',
      'Excluded (doubtful case)',
      'Not measurable',
      'Co-occurring',
      'Provisional',
    ]);
    expect(
      [
        'Events',
        'Cases',
        'Grouped events',
        'Valid cases',
        'Co-occurring',
        'Provisional',
        'Not measurable',
      ].map((label) => factOf(label)),
    ).toStrictEqual(['17', '13', '4', '7', '5', '6', '2 Box score suspect 2']);
    expect(
      ['Awaiting game', 'Excluded (doubtful case)'].map((label) => reasonsOf(label)),
    ).toStrictEqual([['Game not played yet 1'], ['Unusual stakes 2', 'Excluded by you 1']]);
    expect(screen.getByRole('button', { name: 'Excluded (doubtful case)' })).toBeVisible();
    await expectSoundTally();
  });

  it('[SEN-33] shows the events that left the tally by reason, in the order of the glossary', async () => {
    render(
      <ProfileTally
        values={{
          tally: TALLY,
          reasons: REASONS,
          exits: Object.fromEntries([
            ['no_longer_derived', 6],
            ['erased', 5],
            ['replaced_at_import', 4],
            ['deleted', 3],
            ['merged', 2],
            ['dismissed', 1],
          ]),
        }}
      />,
    );

    expect(labels().at(-1)).toBe('Left the tally');
    expect(reasonsOf('Left the tally')).toStrictEqual([
      'Dismissed 1',
      'Merged with another event 2',
      'Deleted 3',
      'Replaced at import 4',
      'Erased by requalification 5',
      'No longer derived from the calendar 6',
    ]);
    await expectSoundTally();
  });

  it('[SEN-20] [IHM-48] lists the reasons of a state in the order of their glossary table, whatever the order of their counts', () => {
    const reasons: CalculationValues['reasons'] = {
      awaitingGame: Object.fromEntries([
        ['statistics_pending', 1],
        ['game_not_played_yet', 2],
      ]),
      notMeasurable: {},
      excluded: {},
    };
    render(<ProfileTally values={{ tally: { ...TALLY, awaitingCount: 3 }, reasons, exits: {} }} />);

    expect(reasonsOf('Awaiting game')).toStrictEqual([
      'Game not played yet 2',
      'Statistics pending 1',
    ]);
  });

  it('[SEN-33] shows no exit while no event left the tally, and no reason for a state without cases', async () => {
    const none = { awaitingGame: {}, notMeasurable: {}, excluded: {} };
    render(<ProfileTally values={{ tally: TALLY, reasons: none, exits: {} }} />);

    expect(screen.getByRole('heading', { name: 'Tally' })).toBeVisible();
    expect(screen.queryByText('Left the tally')).not.toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    expect(factOf('Excluded (doubtful case)')).toBe('3');
    await expectSoundTally();
  });
});
