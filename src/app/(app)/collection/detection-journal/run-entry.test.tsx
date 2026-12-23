import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { RunEntry } from './run-entry';

import type { DetectionJournalEntry } from '@/lib/detection';

// 18 November 2026 at 00:30 UTC, 01:30 on the 18th in Paris.
const STARTED_AT = toEpochMs(Date.UTC(2026, 10, 18, 0, 30));
const PARIS = 'Europe/Paris';

// Counters that all differ, so that a value shown under another counter's label fails.
const ENTRY: DetectionJournalEntry = {
  id: 7,
  taskRunId: 41,
  taskKey: 'detection',
  startedAt: STARTED_AT,
  counters: {
    articlesReceived: 1250,
    articlesNotPrefilteredIn: 40,
    articlesClassified: 31,
    articlesClassifiedWithoutFact: 12,
    articlesFailed: 3,
    articlesStillQueued: 7,
    factsAttachedToExistingEvent: 9,
    factsBelowThreshold: 6,
    factsBelowCoverageThreshold: 2,
    factsOld: 4,
    factsAlreadyReportedByBacktest: 1,
    proposalsSubmitted: 5,
    occurrencesAdded: 8,
    descriptionsReplaced: 11,
    eventsCreated: 13,
    quotaCallsUsed: 34,
    quotaCallsLeft: 966,
  },
};

/** The counters listed under the label of a unit, each as its label and its value. */
function countersUnder(unit: string): readonly (readonly [string, string])[] {
  const list = screen.getByRole('group', { name: unit });
  const values = within(list).getAllByRole('definition');
  return within(list)
    .getAllByRole('term')
    .map((term, index) => [term.textContent, values[index]?.textContent ?? '']);
}

describe('RunEntry', () => {
  it('[DET-55] [CA-DET-33] [CL-DET-25] shows the task, its start in the owner’s zone, and each counter of DET-55 under its unit: per article, per fact, calls', () => {
    render(<RunEntry entry={ENTRY} zone={PARIS} />);

    expect(screen.getByText('Event detection, started Wed 18 Nov 2026, 01:30')).toBeVisible();
    expect(countersUnder('Per article')).toStrictEqual([
      ['Articles received', '1,250'],
      ['Not prefiltered in', '40'],
      ['Classified', '31'],
      ['Classified without fact', '12'],
      ['Failed classifications', '3'],
      ['Still queued', '7'],
    ]);
    expect(countersUnder('Per fact')).toStrictEqual([
      ['Attached to an existing event', '9'],
      ['Below threshold', '6'],
      ['Below the coverage threshold', '2'],
      ['Old facts', '4'],
      ['Already reported by a backtest', '1'],
      ['Proposals submitted', '5'],
      ['Occurrences added', '8'],
      ['Descriptions replaced', '11'],
      ['Events created', '13'],
    ]);
    expect(countersUnder('Calls')).toStrictEqual([
      ['Quota used', '34'],
      ['Quota left', '966'],
    ]);
  });

  it('[DET-55] names a run of the queue resumption, and the calls left as not known while no answer gave them', () => {
    const resumed: DetectionJournalEntry = {
      ...ENTRY,
      taskKey: 'classification-resume',
      counters: { ...ENTRY.counters, quotaCallsLeft: null },
    };

    render(<RunEntry entry={resumed} zone="America/New_York" />);

    expect(
      screen.getByText('Classification queue resumption, started Tue 17 Nov 2026, 19:30'),
    ).toBeVisible();
    expect(countersUnder('Calls')).toStrictEqual([
      ['Quota used', '34'],
      ['Quota left', 'Not known'],
    ]);
  });
});
