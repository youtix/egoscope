import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { noTrendState } from './no-trend-state';

import type { TypeDetail } from '@/lib/taxonomy';

/** The media storm, a validated research type, unless `overrides` say otherwise. */
function typeOf(overrides: Partial<TypeDetail> = {}): TypeDetail {
  return {
    id: 'media-storm',
    status: 'validated',
    origin: 'scoping',
    createdAt: toEpochMs(Date.UTC(2026, 10, 2, 8)),
    sheet: {
      name: 'Media storm',
      definition: 'Several outlets write about the player at once.',
      inclusionCriteria: 'Three outlets or more within two days.',
      exclusionCriteria: 'A routine game preview.',
      datingRule: 'The day of the third article.',
      knownInAdvance: false,
      genericExample: 'A player leads the national news for two days.',
      documentationDifficulty: 'medium',
      cautionNotes: null,
      isIntimateSubject: false,
      coverageThresholdOutlets: null,
      coverageThresholdDays: null,
    },
    currentVersionNumber: 1,
    calendarDerivation: null,
    switchedOffCriterion: null,
    rejectionReason: null,
    rejectionComment: null,
    withdrawalReasonKind: null,
    withdrawalReason: null,
    noFitReason: null,
    rowVersion: 1,
    mergedInto: null,
    mergedFrom: [],
    splitFrom: null,
    splitInto: [],
    transitions: [],
    occurrenceCount: 0,
    illustrationSources: [],
    ...overrides,
  };
}

describe('noTrendState', () => {
  it.each([
    [
      'proposed',
      'A proposed type serves no calculation until you validate it, so it has no case and no trend.',
    ],
    ['rejected', 'A rejected type serves no calculation, so it has no case and no trend.'],
    ['withdrawn', 'This type is withdrawn and holds no case, so it has no trend.'],
  ] as const)(
    '[SEN-19] [IHM-56] [BKT-02] says why a %s type has no trend, with no backtest to request',
    (status, reason) => {
      expect(noTrendState(typeOf({ status }))).toStrictEqual({
        title: 'No trend for this type',
        reason,
        canRequestBacktest: false,
      });
    },
  );

  it('[IHM-56] [BKT-02] says that no event of a validated research type was found, which a backtest looks for', () => {
    expect(noTrendState(typeOf())).toStrictEqual({
      title: 'No case for this type yet',
      reason:
        "No event of this type has been found yet, so there is no case and no trend. A backtest looks for a player's past events.",
      canRequestBacktest: true,
    });
  });

  it('[IHM-56] [CL-BKT-03] says that the events of a validated calendar-derived type come from the calendar, with no backtest to request', () => {
    expect(noTrendState(typeOf({ calendarDerivation: 'birthday' }))).toStrictEqual({
      title: 'No case for this type yet',
      reason:
        'Its events come from the calendar of the followed players, not from a backtest: they appear once a followed player has such a game.',
      canRequestBacktest: false,
    });
  });
});
