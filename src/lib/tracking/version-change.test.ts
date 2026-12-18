import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { versionChange, versionsAfter } from './version-change';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
// The start of his game, and the creation of his case two days before.
const TIP_OFF = toEpochMs(Date.UTC(2026, 10, 11, 0, 30));
const CREATED = toEpochMs(TIP_OFF - 2 * DAY_MS);
// A job an hour after the start.
const JOB_AT = toEpochMs(TIP_OFF + HOUR_MS);
const POSSIBLE = {
  source: 'player_profile',
  level: 'possible',
  direction: 'increase',
  announcedMeanGap: 0.85,
  caseCount: 6,
  profileConfidence: 'medium',
} as const;
// Version 1 without forecast at the creation, and the possible profile an hour later, as stored.
const FIRST = { id: 1, effectiveAt: CREATED, forecast: null };
const SECOND = { id: 2, effectiveAt: toEpochMs(CREATED + HOUR_MS), forecast: POSSIBLE };
const STORED = [FIRST, SECOND];
// A job before the game, and one after its start, for a case whose game starts at the tip-off.
const BEFORE = { startAt: TIP_OFF, at: CREATED, inForce: null, seenAt: null };
const AFTER = { startAt: TIP_OFF, at: JOB_AT, inForce: POSSIBLE, seenAt: null };

describe('the change of a tracked case’s forecast versions', () => {
  it.each([
    ['source', { source: 'general_trend' }],
    ['level', { level: 'probable' }],
    ['direction', { direction: 'decrease' }],
    ['mean gap', { announcedMeanGap: 0.3 }],
    ['case count', { caseCount: 7 }],
    ['confidence', { profileConfidence: 'high' }],
  ] as const)(
    '[CL-SEN-18] [SUI-09] tells a replacement that changes only the %s of a version, before and after the start',
    (_field, changed) => {
      const forecast = { ...POSSIBLE, ...changed };
      const replaced = { effectiveAt: toEpochMs(CREATED + HOUR_MS), forecast };
      const derived = [FIRST, replaced];

      expect(versionChange(STORED, derived, BEFORE)).toStrictEqual({
        removed: [SECOND],
        added: [replaced],
      });
      expect(versionChange(STORED, derived, { ...AFTER, inForce: forecast })).toStrictEqual({
        removed: [],
        added: [{ effectiveAt: JOB_AT, forecast }],
      });
    },
  );

  it('[CL-SEN-18] [SUI-09] tells a replacement that moves only the instant of a version', () => {
    const moved = { effectiveAt: toEpochMs(CREATED + 2 * HOUR_MS), forecast: POSSIBLE };

    expect(versionChange(STORED, [FIRST, moved], BEFORE)).toStrictEqual({
      removed: [SECOND],
      added: [moved],
    });
  });

  it('[SUI-09] [CL-SUI-03] keeps the stored versions that the history still gives and adds only the new ones, before the start as after it', () => {
    const later = { effectiveAt: toEpochMs(TIP_OFF + 2 * HOUR_MS), forecast: null };
    const derived = [FIRST, { effectiveAt: SECOND.effectiveAt, forecast: POSSIBLE }, later];

    expect(versionChange(STORED, derived, BEFORE)).toStrictEqual({ removed: [], added: [later] });
    expect(versionChange(STORED, derived, AFTER)).toStrictEqual({ removed: [], added: [later] });
    expect(versionChange(STORED, STORED, AFTER)).toStrictEqual({ removed: [], added: [] });
  });

  it('[CL-SEN-18] [CL-SUI-03] keeps the versions of a started case after a replacement, adding one at the job’s instant only when the forecast in force changes', () => {
    const replaced = [{ effectiveAt: CREATED, forecast: { ...POSSIBLE, caseCount: 7 } }];

    expect(versionChange(STORED, replaced, AFTER)).toStrictEqual({ removed: [], added: [] });
    expect(versionChange(STORED, replaced, { ...AFTER, inForce: null })).toStrictEqual({
      removed: [],
      added: [{ effectiveAt: JOB_AT, forecast: null }],
    });
  });

  it('[CL-SEN-18] [SUI-09] takes at its own instant, once the game has started, only a version effective after the last succeeded run and the last stored version', () => {
    const late = { effectiveAt: toEpochMs(TIP_OFF - HOUR_MS), forecast: POSSIBLE };
    const seenAt = (at: number | null) =>
      versionChange([FIRST], [FIRST, late], {
        ...AFTER,
        seenAt: at === null ? null : toEpochMs(at),
      });

    expect(seenAt(TIP_OFF - HOUR_MS)).toStrictEqual({
      removed: [],
      added: [{ effectiveAt: JOB_AT, forecast: POSSIBLE }],
    });
    expect(seenAt(TIP_OFF - HOUR_MS - 1)).toStrictEqual({ removed: [], added: [late] });
    expect(seenAt(CREATED - HOUR_MS)).toStrictEqual({ removed: [], added: [late] });
    expect(seenAt(null)).toStrictEqual({ removed: [], added: [late] });
  });

  it('[CL-SUI-17] [CL-SUI-18] gives a case that has no version none once its game has started, and all those of the history before', () => {
    const derived = [{ effectiveAt: CREATED, forecast: POSSIBLE }];

    expect(versionChange([], derived, AFTER)).toStrictEqual({ removed: [], added: [] });
    expect(versionChange([], derived, { ...AFTER, startAt: toEpochMs(JOB_AT + 1) })).toStrictEqual({
      removed: [],
      added: derived,
    });
    expect(versionChange([], derived, { ...AFTER, startAt: null })).toStrictEqual({
      removed: [],
      added: derived,
    });
    expect(versionChange([], derived, { ...AFTER, startAt: JOB_AT })).toStrictEqual({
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
