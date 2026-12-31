import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { frozenFactsOf } from './profile-facts';

import type { SheetSnapshot } from '@/lib/alerts';

const NO_FACTS = {
  confidenceReasons: [],
  warnings: [],
  isIncompleteProfile: false,
  earlierVersionCaseCount: 0,
  excludedByCriterion: [],
};

/** A frozen profile of the example of 09 whose stored detail is `detail`. */
const frozenWith = (detail: unknown): SheetSnapshot => ({
  meanGap: 0.83,
  rangeLow: 0.07,
  rangeHigh: 1.59,
  validCount: 7,
  historicalCount: 5,
  trackedCount: 2,
  excludedCount: 2,
  playerCount: null,
  verdictLevel: 'possible',
  verdictDirection: 'increase',
  profileConfidence: 'low',
  fragile: false,
  validCaseThreshold: 5,
  computedAt: toEpochMs(Date.UTC(2026, 10, 17, 8, 5)),
  detail,
});

describe('frozenFactsOf', () => {
  it('[ALE-09] [ALE-19] reads every fact that the detail of a frozen profile keeps, and leaves its notices', () => {
    const warnings = [
      { kind: 'confounder_not_separable', criterion: 'injury_return' },
      { kind: 'all_excluded_for_unusual_stakes' },
      { kind: 'birthday_not_recorded' },
      { kind: 'birthday_counted_from', season: '2019-20' },
      { kind: 'team_history_from', season: '2021-22' },
    ];
    const excludedReasons = Object.fromEntries([
      ['manual', 1],
      ['injury_return', 2],
    ]);
    const reasons = [
      'high_dispersion',
      'high_doubtful_share',
      'fragile_verdict',
      'dominant_player',
    ];

    expect(
      frozenFactsOf(
        frozenWith({
          confidenceStepDownReasons: reasons,
          earlierVersionCaseCount: 3,
          notices: ['a notice'],
          warnings,
          excludedReasons,
          isIncomplete: true,
        }),
      ),
    ).toStrictEqual({
      confidenceReasons: reasons,
      warnings,
      isIncompleteProfile: true,
      earlierVersionCaseCount: 3,
      excludedByCriterion: [
        { criterion: 'injury_return', count: 2 },
        { criterion: 'manual', count: 1 },
      ],
    });
  });

  it('[ALE-09] gives no entry to a criterion that excluded no case', () => {
    const { excludedByCriterion } = frozenFactsOf(
      frozenWith({
        excludedReasons: Object.fromEntries([
          ['injury_return', 0],
          ['manual', 1],
        ]),
      }),
    );

    expect(excludedByCriterion).toStrictEqual([{ criterion: 'manual', count: 1 }]);
  });

  it.each([
    ['a section without a profile', null],
    ['a profile without a detail', frozenWith(null)],
    ['a detail without any key', frozenWith({})],
  ])('[ALE-09] gives the empty facts for %s', (_name, snapshot) => {
    expect(frozenFactsOf(snapshot)).toStrictEqual(NO_FACTS);
  });

  it.each([
    ['confidenceStepDownReasons', ['secret-value']],
    ['earlierVersionCaseCount', -1],
    ['warnings', [{ kind: 'secret-value' }]],
    ['warnings', [{ kind: 'confounder_not_separable', criterion: 'manual' }]],
    ['excludedReasons', { 'secret-value': 1 }],
    ['excludedReasons', { manual: 'secret-value' }],
    ['isIncomplete', 'secret-value'],
  ])('refuses a %s that holds something else, and names the key alone', (key, value) => {
    expect(() => frozenFactsOf(frozenWith({ [key]: value }))).toThrow(
      new Error(`The frozen detail of a profile cannot be read: ${key}.`),
    );
  });

  it('refuses a detail that is no object', () => {
    expect(() => frozenFactsOf(frozenWith('secret-value'))).toThrow(
      new Error('The frozen detail of a profile cannot be read: detail.'),
    );
  });
});
