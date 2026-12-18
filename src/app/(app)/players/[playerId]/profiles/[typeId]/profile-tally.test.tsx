import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { assertNoBettingWords } from '@/lib/wording';

import { ProfileTally } from './profile-tally';

import type { CalculationValues } from '@/lib/sensitivity';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

// Twelve events of seven valid cases, two grouped into a case, one awaiting its game, two
// excluded, one of them by the owner, one not measurable.
const TALLY: CalculationValues['tally'] = {
  eventCount: 12,
  caseCount: 11,
  groupedEventCount: 2,
  awaitingCount: 1,
  validCount: 7,
  excludedCount: 2,
  manuallyExcludedCount: 1,
  notMeasurableCount: 1,
  coOccurringCount: 1,
  provisionalGapCount: 1,
  historicalValidCount: 7,
  trackedValidCount: 0,
  lowResearchConfidenceCount: 0,
  aboveZeroCount: 5,
  belowZeroCount: 2,
};
const REASONS: CalculationValues['reasons'] = {
  awaitingGame: Object.fromEntries([['game_not_played_yet', 1]]),
  notMeasurable: Object.fromEntries([['box_score_suspect', 1]]),
  excluded: Object.fromEntries([
    ['manual', 1],
    ['unusual_stakes', 1],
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
    ).toStrictEqual(['12', '11', '2', '7', '1', '1', '1 Box score suspect 1']);
    expect(
      ['Awaiting game', 'Excluded (doubtful case)'].map((label) => reasonsOf(label)),
    ).toStrictEqual([['Game not played yet 1'], ['Unusual stakes 1', 'Excluded by you 1']]);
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
            ['no_longer_derived', 1],
            ['dismissed', 2],
            ['replaced_at_import', 1],
          ]),
        }}
      />,
    );

    expect(labels().at(-1)).toBe('Left the tally');
    expect(reasonsOf('Left the tally')).toStrictEqual([
      'Dismissed 2',
      'Replaced at import 1',
      'No longer derived from the calendar 1',
    ]);
    await expectSoundTally();
  });

  it('[SEN-33] shows no exit while no event left the tally, and no reason for a state without cases', async () => {
    const none = { awaitingGame: {}, notMeasurable: {}, excluded: {} };
    render(<ProfileTally values={{ tally: TALLY, reasons: none, exits: {} }} />);

    expect(screen.getByRole('heading', { name: 'Tally' })).toBeVisible();
    expect(screen.queryByText('Left the tally')).not.toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    expect(factOf('Excluded (doubtful case)')).toBe('2');
    await expectSoundTally();
  });
});
