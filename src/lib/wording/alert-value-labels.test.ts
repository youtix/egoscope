import { describe, expect, it } from 'vitest';

import { ALERT_VALUE_LABELS } from './alert-value-labels';
import { VALUE_LABELS, valueLabel } from './value-labels';

describe('the value labels of the alert sheets', () => {
  it('[ALE-16] [ALE-23] are sets that VALUE_LABELS takes whole, so that valueLabel reads each of them', () => {
    const sets = Object.entries(ALERT_VALUE_LABELS);
    const taken = new Map<string, unknown>(Object.entries(VALUE_LABELS));

    expect(sets.map(([set]) => set)).toStrictEqual([
      'CaveatKind',
      'KnownContextReason',
      'ProfileStatusNotice',
      'ExpectedGameUnknownReason',
      'ExpectedGameChangeReason',
      'ProfileSnapshotState',
      'AlertSheetTiming',
      'ExpectedGameState',
      'AlertSheetCancellationReason',
      'AlertSheetUpdateKind',
    ]);
    expect(sets.filter(([set, values]) => taken.get(set) !== values)).toStrictEqual([]);
  });

  it('[ALE-16] labels each caveat and each fact of a known context', () => {
    expect(valueLabel('CaveatKind', 'small_sample')).toBe('Small sample');
    expect(valueLabel('CaveatKind', 'confounder_not_separable')).toBe(
      'Criterion switched off for this type',
    );
    expect(
      (['high_stakes', 'injury_return_flagged', 'opponent_strength'] as const).map((value) =>
        valueLabel('KnownContextReason', value),
      ),
    ).toStrictEqual(['High-stakes game', 'Return from injury flagged', 'Opponent strength']);
  });

  it('[ALE-23] [ALE-15] [ALE-05] labels why an expected game changed or is unknown, and a profile being computed', () => {
    expect(
      (
        [
          'postponed',
          'brought_forward',
          'canceled',
          'player_did_not_play',
          'reference_date_moved',
        ] as const
      ).map((value) => valueLabel('ExpectedGameChangeReason', value)),
    ).toStrictEqual([
      'Postponed',
      'Brought forward',
      'Canceled',
      'Player did not play',
      'Reference date moved',
    ]);
    expect(valueLabel('ExpectedGameUnknownReason', 'stats_source_unavailable')).toBe(
      'Stats source unavailable',
    );
    expect(valueLabel('ProfileStatusNotice', 'recalculation_in_progress')).toBe(
      'Recalculation in progress',
    );
    expect(valueLabel('ProfileSnapshotState', 'pending')).toBe('Profile being computed');
  });

  it('[ALE-06] [ALE-24] [ALE-15] labels the late mark of a sheet and the state of its live expected game', () => {
    expect(
      (['produced_before_tip_off', 'late'] as const).map((value) =>
        valueLabel('AlertSheetTiming', value),
      ),
    ).toStrictEqual(['Produced before tip-off', 'Late']);
    expect(
      (['current', 'unknown'] as const).map((value) => valueLabel('ExpectedGameState', value)),
    ).toStrictEqual(['Expected game', 'Expected game unknown']);
  });

  it('[ALE-22] [ALE-31] [CL-ALE-13] labels why a sheet is canceled', () => {
    expect(
      (['all_events_dismissed', 'attachment_corrected', 'event_no_longer_applies'] as const).map(
        (value) => valueLabel('AlertSheetCancellationReason', value),
      ),
    ).toStrictEqual(['All events dismissed', 'Attachment corrected', 'Event no longer applies']);
  });

  it('[ALE-20] [ALE-28] [ALE-31] labels each kind of entry of the update journal of a sheet', () => {
    expect(
      ALERT_VALUE_LABELS.AlertSheetUpdateKind.map(([kind]) =>
        valueLabel('AlertSheetUpdateKind', kind),
      ),
    ).toStrictEqual([
      'Event added',
      'Source added',
      'Event dismissed',
      'Event reinstated',
      'Expected game changed',
      'Late mark changed',
      'Context corrected',
      'Attachment corrected',
      'Profile values entered',
      'Profile changed since issue',
      'Caveats changed',
      'Status changed',
      'Outcome recorded',
      'Outcome value changed',
      'Event no longer applies',
    ]);
  });
});
