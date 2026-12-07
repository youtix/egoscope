import { describe, expect, it } from 'vitest';

import { toEpochMs, toIsoDate } from '@/lib/time';

import { lineWarnings } from './line-warnings';

import type { TypeCoverageEntry } from '@/lib/backtests';
import type { ProfileWarning, SwitchableCriterion } from '@/lib/sensitivity';

// The import that covered the types, Wednesday 18 November 2026.
const IMPORTED_AT = toEpochMs(Date.UTC(2026, 10, 18, 23, 30));

/** A covered period of an import, both days included. */
function periodOf(startOn: string, endOn: string) {
  return {
    startOn: toIsoDate(startOn),
    endOn: toIsoDate(endOn),
    sheetVersionNumber: 1,
    origin: 'import',
    importId: 1,
    recordedAt: IMPORTED_AT,
  } satisfies TypeCoverageEntry['coveredPeriods'][number];
}

/** The player's coverage of a research type, complete up to 18 November 2026 unless told otherwise. */
function coveredOf(more: Partial<TypeCoverageEntry> = {}): TypeCoverageEntry {
  return {
    eventTypeId: 'trade-rumor',
    name: 'Trade rumor',
    coveredPeriods: [periodOf('2019-10-23', '2022-06-30'), periodOf('2022-07-01', '2026-11-18')],
    isIncluded: true,
    isCoveredUnderEarlierVersion: false,
    firstUncoveredOn: toIsoDate('2026-11-19'),
    ...more,
  };
}

const NOT_COVERED = coveredOf({ coveredPeriods: [], isIncluded: false, firstUncoveredOn: null });

/** The permanent warning of a criterion switched off for a type (record 0016, CL-SEN-13). */
const switchedOff = (criterion: SwitchableCriterion): ProfileWarning => ({
  kind: 'confounder_not_separable',
  criterion,
});
const INSEPARABLE = 'The effect cannot be separated from it.';

describe('lineWarnings', () => {
  it('[SEN-46] warns of a type not covered by the backtest and of an incomplete coverage, never of a complete one', () => {
    const hole = [periodOf('2019-10-23', '2021-06-30'), periodOf('2022-07-01', '2026-11-18')];
    // Its last day was researched under a sheet version older than the broadening.
    const late = [periodOf('2019-10-23', '2026-11-17'), periodOf('2026-11-18', '2026-11-18')];
    const entries = [
      coveredOf(),
      coveredOf({ coveredPeriods: hole, firstUncoveredOn: toIsoDate('2021-07-01') }),
      coveredOf({ isCoveredUnderEarlierVersion: true, firstUncoveredOn: null }),
      coveredOf({ coveredPeriods: late, firstUncoveredOn: toIsoDate('2026-11-18') }),
      coveredOf({ firstUncoveredOn: null }),
      NOT_COVERED,
    ];

    expect(entries.map((entry) => lineWarnings([], entry, undefined))).toStrictEqual([
      [],
      ['incomplete profile'],
      ['incomplete profile'],
      ['incomplete profile'],
      [],
      ['type not covered by the backtest'],
    ]);
  });

  it('[SEN-46] [BKT-06] warns of an incomplete profile when the coverage stops before the last day that an import planned: a cut answer, a type left out', () => {
    // The answer to the request of 11 November 2026 stopped at the end of the 2024-25 season (H-BKT-12).
    const cut = coveredOf({
      coveredPeriods: [periodOf('2019-10-23', '2025-06-30')],
      firstUncoveredOn: toIsoDate('2025-07-01'),
    });
    // A supplement planned the type from 2022-07-01 to 11 November 2026, and its import left it out.
    const leftOut = coveredOf({
      coveredPeriods: [periodOf('2019-10-23', '2022-06-30')],
      firstUncoveredOn: toIsoDate('2022-07-01'),
    });

    expect([
      lineWarnings([], cut, '2026-11-11'),
      lineWarnings([], leftOut, '2026-11-11'),
      lineWarnings([], cut, '2025-07-01'),
      // Planned up to the last day it covers, or planned by no import: complete.
      lineWarnings([], cut, '2025-06-30'),
      lineWarnings([], cut, undefined),
      // Complete up to the planned end: the days gone by since are no gap (BKT-09).
      lineWarnings([], coveredOf(), '2026-11-18'),
      // A type that no import covered is not covered, whatever was planned.
      lineWarnings([], NOT_COVERED, '2026-11-11'),
    ]).toStrictEqual([
      ['incomplete profile'],
      ['incomplete profile'],
      ['incomplete profile'],
      [],
      [],
      [],
      ['type not covered by the backtest'],
    ]);
  });

  it('[CL-JOU-23] [CL-SEN-03] [CL-STA-24] never marks a calendar-derived type not covered, and gives its own mentions', () => {
    const lists: readonly (readonly ProfileWarning[])[] = [
      [{ kind: 'birthday_not_recorded' }],
      [{ kind: 'team_history_from', season: '2003-04' }],
      [{ kind: 'birthday_counted_from', season: '1996-97' }],
      [],
    ];

    expect(lists.map((warnings) => lineWarnings(warnings, undefined, undefined))).toStrictEqual([
      ['birthday not recorded: no birthday events'],
      ['Team history starts with the 2003-04 season.'],
      ['Birthday games are counted from the 1996-97 season on.'],
      [],
    ]);
  });

  it('[SEN-46] [CL-SEN-13] warns on every profile of a type with a switched-off criterion, research or calendar-derived, after its coverage warnings', () => {
    const counted: ProfileWarning = { kind: 'birthday_counted_from', season: '1996-97' };
    const stakes = switchedOff('unusual_stakes');

    expect([
      lineWarnings([stakes], coveredOf(), undefined),
      lineWarnings([switchedOff('co_occurring')], NOT_COVERED, undefined),
      lineWarnings(
        [counted, stakes, { kind: 'all_excluded_for_unusual_stakes' }],
        undefined,
        undefined,
      ),
    ]).toStrictEqual([
      [`Criterion switched off for this type: Unusual stakes. ${INSEPARABLE}`],
      [
        'type not covered by the backtest',
        `Criterion switched off for this type: Co-occurring. ${INSEPARABLE}`,
      ],
      [
        'Birthday games are counted from the 1996-97 season on.',
        `Criterion switched off for this type: Unusual stakes. ${INSEPARABLE}`,
      ],
    ]);
  });

  it('[SEN-46] [CL-SEN-13] names each criterion that a type can switch off', () => {
    const criteria: readonly SwitchableCriterion[] = [
      'playing_time_too_low',
      'injury_return',
      'unusual_stakes',
      'opponent_strength',
      'co_occurring',
    ];
    const labels = [
      'Playing time too low',
      'Return from injury',
      'Unusual stakes',
      'Opponent strength',
      'Co-occurring',
    ];

    expect(
      criteria.map((criterion) => lineWarnings([switchedOff(criterion)], undefined, undefined)),
    ).toStrictEqual(
      labels.map((label) => [`Criterion switched off for this type: ${label}. ${INSEPARABLE}`]),
    );
  });

  it('leaves the exclusion of every case for unusual stakes to the profile detail', () => {
    expect(
      lineWarnings([{ kind: 'all_excluded_for_unusual_stakes' }], coveredOf(), undefined),
    ).toStrictEqual([]);
  });
});
