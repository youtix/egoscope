import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { firstLabels } from './first-labels';
import { verdictHistoryProps } from './verdict-history-props';

import type { VerdictChangeEntry } from '@/lib/sensitivity';

const PARIS = 'Europe/Paris';

// The parameter change of Tuesday 1 July 2025 at 09:00 in Paris, then new cases on
// Wednesday 2 July 2025 at 10:15.
const FIRST_AT = toEpochMs(Date.UTC(2025, 6, 1, 7));
const SECOND_AT = toEpochMs(Date.UTC(2025, 6, 2, 8, 15));

const CHANGES: readonly VerdictChangeEntry[] = [
  {
    changedAt: FIRST_AT,
    from: { verdict: { level: 'possible', direction: 'increase' }, profileConfidence: 'medium' },
    to: { verdict: { level: 'inconclusive', direction: null }, profileConfidence: 'low' },
    cause: 'parameter_change',
  },
  {
    changedAt: SECOND_AT,
    from: { verdict: { level: 'inconclusive', direction: null }, profileConfidence: 'low' },
    to: { verdict: { level: 'probable', direction: 'decrease' }, profileConfidence: 'high' },
    cause: 'new_cases',
  },
];

describe('verdictHistoryProps', () => {
  it('[SEN-37] writes each change in the order of the read, dated in the zone, with the old and the new verdict and confidence in words and its cause', () => {
    expect(verdictHistoryProps(CHANGES, PARIS, firstLabels())).toStrictEqual({
      heading: 'Verdict history',
      labels: {
        before: 'Before',
        after: 'After',
        cause: 'Cause',
      },
      entries: [
        {
          key: '0',
          changedAt: 'Tue 1 Jul 2025, 09:00',
          terms: {
            verdict: { text: 'Verdict', term: 'verdict', plain: false },
            confidence: { text: 'Profile confidence', term: 'profileConfidence', plain: false },
          },
          before: { verdict: 'possible, increase', confidence: 'Medium' },
          after: { verdict: 'inconclusive', confidence: 'Low' },
          cause: 'Parameter change',
        },
        {
          key: '1',
          changedAt: 'Wed 2 Jul 2025, 10:15',
          terms: {
            verdict: { text: 'Verdict', term: 'verdict', plain: true },
            confidence: { text: 'Profile confidence', term: 'profileConfidence', plain: true },
          },
          before: { verdict: 'inconclusive', confidence: 'Low' },
          after: { verdict: 'probable, decrease', confidence: 'High' },
          cause: 'New cases',
        },
      ],
      empty: {
        title: 'No change recorded yet',
        reason:
          'Neither the verdict nor the profile confidence has changed since the first calculation. A later calculation that changes one of them adds a line here.',
      },
    });
  });

  it('[SEN-37] [IHM-56] gives no entry, and says why and what fills the history, before any change', () => {
    const { entries, empty } = verdictHistoryProps([], PARIS, firstLabels());

    expect(entries).toStrictEqual([]);
    expect(empty).toStrictEqual({
      title: 'No change recorded yet',
      reason:
        'Neither the verdict nor the profile confidence has changed since the first calculation. A later calculation that changes one of them adds a line here.',
    });
  });

  it("[IHM-15] [CL-IHM-26] writes plain from the first change a term that another part of its block labeled first, by the block's one tracker", () => {
    const isPlain = firstLabels();
    isPlain('verdict');

    expect(
      verdictHistoryProps(CHANGES, PARIS, isPlain).entries.map(({ terms }) => [
        terms.verdict.plain,
        terms.confidence.plain,
      ]),
    ).toStrictEqual([
      [true, false],
      [true, true],
    ]);
  });
});
