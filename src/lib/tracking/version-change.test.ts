import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { versionChange, versionsAfter } from './version-change';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
// The start of his game, and the creation of his case two days before.
const TIP_OFF = toEpochMs(Date.UTC(2026, 10, 11, 0, 30));
const CREATED = toEpochMs(TIP_OFF - 2 * DAY_MS);
// A job an hour after the start.
const JOB_AT = toEpochMs(TIP_OFF + HOUR_MS);
// The case threshold of the pair's calculations (SEN-31).
const THRESHOLD = 6;
// Values of a historical-only profile or trend, as a recalculation writes them.
const INCONCLUSIVE = {
  validCount: 4,
  meanGap: 0.1,
  verdictLevel: 'inconclusive',
  verdictDirection: null,
  profileConfidence: 'low',
} as const;
const POSSIBLE_VALUES = {
  validCount: 6,
  meanGap: 0.85,
  verdictLevel: 'possible',
  verdictDirection: 'increase',
  profileConfidence: 'medium',
} as const;
const PROBABLE_VALUES = {
  validCount: 12,
  meanGap: -0.4,
  verdictLevel: 'probable',
  verdictDirection: 'decrease',
  profileConfidence: 'high',
} as const;
// The forecasts that those values give, from the pair's profile or the type's trend.
const POSSIBLE = {
  source: 'player_profile',
  level: 'possible',
  direction: 'increase',
  announcedMeanGap: 0.85,
  caseCount: 6,
  profileConfidence: 'medium',
} as const;
const TREND_POSSIBLE = { ...POSSIBLE, source: 'general_trend' } as const;
const PROBABLE = {
  source: 'player_profile',
  level: 'probable',
  direction: 'decrease',
  announcedMeanGap: -0.4,
  caseCount: 12,
  profileConfidence: 'high',
} as const;
// Version 1 without forecast at the creation, and the possible profile an hour later, as stored.
const FIRST = { id: 1, effectiveAt: CREATED, forecast: null };
const SECOND = { id: 2, effectiveAt: toEpochMs(CREATED + HOUR_MS), forecast: POSSIBLE };
const STORED = [FIRST, SECOND];
// A job before the game, and one after its start, for a case whose game starts at the tip-off.
const BEFORE = { createdAt: CREATED, startAt: TIP_OFF, at: toEpochMs(TIP_OFF - HOUR_MS) };
const AFTER = { createdAt: CREATED, startAt: TIP_OFF, at: JOB_AT };

type Values = typeof INCONCLUSIVE | typeof POSSIBLE_VALUES | typeof PROBABLE_VALUES;
/** A value version of `values` effective at `at`, written by a job at `recordedAt`, `at` unless a replacement dated it back. */
type Written = Readonly<{ values: Values; at: number; recordedAt?: number }>;

/** The versions of a list, each with its identifier, instants and values. */
const listOf = (written: readonly Written[]) =>
  written.map(({ values, at, recordedAt = at }, index) => ({
    id: index + 1,
    effectiveAt: toEpochMs(at),
    recordedAt: toEpochMs(recordedAt),
    ...values,
  }));
/** A history of the pair's profile, at the case threshold, and of the type's trend. */
const historyOf = (pair: readonly Written[], trend: readonly Written[] = []) => ({
  pairVersions: listOf(pair).map((version) => ({ ...version, validCaseThreshold: THRESHOLD })),
  trendVersions: listOf(trend),
});
// The history that gives the stored versions, whole since the creation: the inconclusive
// profile in force from that instant, the possible one an hour later.
const POSSIBLE_HISTORY = historyOf([
  { values: INCONCLUSIVE, at: CREATED },
  { values: POSSIBLE_VALUES, at: CREATED + HOUR_MS },
]);

describe('the change of a tracked case’s forecast versions', () => {
  it.each([
    ['source', { source: 'general_trend' }],
    ['level', { level: 'probable' }],
    ['direction', { direction: 'decrease' }],
    ['mean gap', { announcedMeanGap: 0.3 }],
    ['case count', { caseCount: 7 }],
    ['confidence', { profileConfidence: 'high' }],
  ] as const)(
    '[CL-SEN-18] [SUI-09] tells a stored version that differs from the history only by its %s',
    (_field, changed) => {
      const stale = { ...SECOND, forecast: { ...POSSIBLE, ...changed } };

      expect(versionChange([FIRST, stale], POSSIBLE_HISTORY, BEFORE)).toStrictEqual({
        removed: [stale],
        added: [{ effectiveAt: SECOND.effectiveAt, forecast: POSSIBLE }],
      });
    },
  );

  it('[CL-SEN-18] [SUI-09] tells a stored version that differs from the history only by its instant', () => {
    const moved = { ...SECOND, effectiveAt: toEpochMs(CREATED + 2 * HOUR_MS) };

    expect(versionChange([FIRST, moved], POSSIBLE_HISTORY, BEFORE)).toStrictEqual({
      removed: [moved],
      added: [{ effectiveAt: SECOND.effectiveAt, forecast: POSSIBLE }],
    });
  });

  it('[SUI-09] [CL-SUI-03] keeps the stored versions that the history still gives and adds only the new ones before the start', () => {
    const later = { values: INCONCLUSIVE, at: TIP_OFF - 2 * HOUR_MS };
    const history = historyOf([
      { values: INCONCLUSIVE, at: CREATED - DAY_MS },
      { values: POSSIBLE_VALUES, at: CREATED + HOUR_MS },
      later,
    ]);

    expect(versionChange(STORED, history, BEFORE)).toStrictEqual({
      removed: [],
      added: [{ effectiveAt: later.at, forecast: null }],
    });
    expect(versionChange(STORED, POSSIBLE_HISTORY, BEFORE)).toStrictEqual({
      removed: [],
      added: [],
    });
  });

  it('[CL-SEN-18] [SUI-09] derives again from a replacement the versions of a case whose game has not started, even when the other list was first written after its creation', () => {
    const replaced = { values: PROBABLE_VALUES, at: CREATED - DAY_MS, recordedAt: BEFORE.at };
    const trend = { values: INCONCLUSIVE, at: CREATED + 3 * HOUR_MS };

    expect(versionChange(STORED, historyOf([replaced], [trend]), BEFORE)).toStrictEqual({
      removed: STORED,
      added: [{ effectiveAt: CREATED, forecast: PROBABLE }],
    });
  });

  it.each([
    [
      "the pair's profile",
      historyOf([{ values: PROBABLE_VALUES, at: CREATED + 3 * HOUR_MS }]),
      PROBABLE,
    ],
    [
      "the type's trend",
      historyOf([], [{ values: POSSIBLE_VALUES, at: CREATED + 3 * HOUR_MS }]),
      TREND_POSSIBLE,
    ],
  ] as const)(
    '[CL-SEN-18] [SUI-09] [CL-SUI-03] keeps the versions of a case whose game has not started, and extends them, when the history no longer holds the values of %s in force since its creation',
    (_list, history, forecast) => {
      expect(versionChange(STORED, history, BEFORE)).toStrictEqual({
        removed: [],
        added: [{ effectiveAt: CREATED + 3 * HOUR_MS, forecast }],
      });
    },
  );

  it.each([
    ['whose game has not started', BEFORE],
    ['whose game has started', AFTER],
  ])(
    '[CL-SEN-18] [SUI-09] dates at its job’s instant, for a case %s, a replacement that dated a version back only to after its creation',
    (_case, timing) => {
      const replaced = {
        values: PROBABLE_VALUES,
        at: CREATED + 2 * HOUR_MS,
        recordedAt: CREATED + 3 * HOUR_MS,
      };

      expect(versionChange(STORED, historyOf([replaced]), timing)).toStrictEqual({
        removed: [],
        added: [{ effectiveAt: replaced.recordedAt, forecast: PROBABLE }],
      });
    },
  );

  it('[SUI-09] [CA-SUI-05] gives a started case each change appended before or after the start at its own instant', () => {
    const turned = { values: POSSIBLE_VALUES, at: TIP_OFF - HOUR_MS };
    const fell = { values: INCONCLUSIVE, at: TIP_OFF + 30 * MINUTE_MS };
    const history = historyOf([{ values: INCONCLUSIVE, at: CREATED - DAY_MS }, turned, fell]);

    expect(versionChange([FIRST], history, AFTER)).toStrictEqual({
      removed: [],
      added: [
        { effectiveAt: turned.at, forecast: POSSIBLE },
        { effectiveAt: fell.at, forecast: null },
      ],
    });
  });

  it('[SUI-09] [CL-SUI-03] gives a started case only the changes after its last stored version', () => {
    const history = historyOf([
      { values: INCONCLUSIVE, at: CREATED - DAY_MS },
      { values: POSSIBLE_VALUES, at: CREATED + HOUR_MS },
      { values: PROBABLE_VALUES, at: TIP_OFF - HOUR_MS },
    ]);

    expect(versionChange(STORED, history, AFTER)).toStrictEqual({
      removed: [],
      added: [{ effectiveAt: toEpochMs(TIP_OFF - HOUR_MS), forecast: PROBABLE }],
    });
  });

  it('[CL-SEN-18] [SUI-09] dates at its job’s instant a replacement written after the start, only when it changes the forecast', () => {
    const jobAt = TIP_OFF + 30 * MINUTE_MS;
    const replaced = (values: Values) =>
      historyOf([], [{ values, at: TIP_OFF - HOUR_MS, recordedAt: jobAt }]);

    expect(versionChange([FIRST], replaced(POSSIBLE_VALUES), AFTER)).toStrictEqual({
      removed: [],
      added: [{ effectiveAt: jobAt, forecast: TREND_POSSIBLE }],
    });
    expect(versionChange([FIRST], replaced(INCONCLUSIVE), AFTER)).toStrictEqual({
      removed: [],
      added: [],
    });
  });

  it('[CL-SEN-18] [SUI-09] dates at its job’s instant a replacement written at the start itself', () => {
    const replaced = { values: PROBABLE_VALUES, at: CREATED, recordedAt: TIP_OFF };

    expect(versionChange(STORED, historyOf([replaced]), AFTER)).toStrictEqual({
      removed: [],
      added: [{ effectiveAt: TIP_OFF, forecast: PROBABLE }],
    });
  });

  it('[CL-SEN-18] derives again the versions of a started case from a replacement written before the start', () => {
    const replaced = { values: PROBABLE_VALUES, at: CREATED, recordedAt: TIP_OFF - 2 * MINUTE_MS };

    expect(versionChange(STORED, historyOf([replaced]), AFTER)).toStrictEqual({
      removed: STORED,
      added: [{ effectiveAt: CREATED, forecast: PROBABLE }],
    });
  });

  it.each([
    ['after the start', TIP_OFF + 30 * MINUTE_MS],
    ['at the start', TIP_OFF],
  ])(
    '[CL-SEN-18] keeps the versions of a started case whose other list was written from %s, a replacement before it aside',
    (_when, trendAt) => {
      const replaced = {
        values: PROBABLE_VALUES,
        at: CREATED,
        recordedAt: TIP_OFF - 2 * MINUTE_MS,
      };
      const history = historyOf([replaced], [{ values: INCONCLUSIVE, at: trendAt }]);

      expect(versionChange(STORED, history, AFTER)).toStrictEqual({
        removed: [],
        added: [{ effectiveAt: trendAt, forecast: PROBABLE }],
      });
    },
  );

  it('[CL-SEN-18] [SUI-09] keeps the versions of a started case whose one value version dated back was written before its creation', () => {
    const probable = { id: 3, effectiveAt: toEpochMs(TIP_OFF - 2 * HOUR_MS), forecast: PROBABLE };
    // The pair's latest version, and the trend's one version, which a replacement wrote nine
    // days before the creation and dated back a day further.
    const history = historyOf(
      [{ values: PROBABLE_VALUES, at: probable.effectiveAt }],
      [{ values: INCONCLUSIVE, at: CREATED - 10 * DAY_MS, recordedAt: CREATED - 9 * DAY_MS }],
    );

    expect(versionChange([...STORED, probable], history, AFTER)).toStrictEqual({
      removed: [],
      added: [],
    });
  });

  it('[CL-SEN-18] derives again the versions of a started case from a replacement written at its creation itself', () => {
    const replaced = { values: PROBABLE_VALUES, at: CREATED - DAY_MS, recordedAt: CREATED };

    expect(versionChange(STORED, historyOf([replaced]), AFTER)).toStrictEqual({
      removed: STORED,
      added: [{ effectiveAt: CREATED, forecast: PROBABLE }],
    });
  });

  it('[SUI-09] [CL-SEN-18] keeps the versions of a started case whose earlier value versions the daily purge removed', () => {
    // The possible profile of the stored versions is purged, the probable one appended before
    // the start kept.
    const appended = { values: PROBABLE_VALUES, at: TIP_OFF - HOUR_MS };

    expect(versionChange(STORED, historyOf([appended]), AFTER)).toStrictEqual({
      removed: [],
      added: [{ effectiveAt: appended.at, forecast: PROBABLE }],
    });
  });

  it('[CL-SUI-17] [CL-SUI-18] gives a case that has no version none once its game has started, and all those of the history before', () => {
    const history = historyOf([{ values: POSSIBLE_VALUES, at: CREATED - DAY_MS }]);
    const all = [{ effectiveAt: CREATED, forecast: POSSIBLE }];

    expect(versionChange([], history, AFTER)).toStrictEqual({ removed: [], added: [] });
    expect(versionChange([], history, { ...AFTER, startAt: toEpochMs(JOB_AT + 1) })).toStrictEqual({
      removed: [],
      added: all,
    });
    expect(versionChange([], history, { ...AFTER, startAt: null })).toStrictEqual({
      removed: [],
      added: all,
    });
    expect(versionChange([], history, { ...AFTER, startAt: JOB_AT })).toStrictEqual({
      removed: [],
      added: [],
    });
  });

  it('[SUI-09] gives the versions that a case holds once its change is written', () => {
    const added = { effectiveAt: JOB_AT, forecast: null };

    expect(versionsAfter(STORED, { removed: [SECOND], added: [added] })).toStrictEqual([
      FIRST,
      added,
    ]);
  });
});
