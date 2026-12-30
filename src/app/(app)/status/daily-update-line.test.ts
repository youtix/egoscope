import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { dailyUpdateLine } from './daily-update-line';

import type { DailyUpdateState } from '@/lib/games';
import type { EpochMs } from '@/lib/time';

/** An instant of November 2026 in UTC, an hour behind Paris and five ahead of New York. */
const nov = (day: number, hour: number, minute = 0): EpochMs =>
  toEpochMs(Date.UTC(2026, 10, day, hour, minute));
const PARIS = 'Europe/Paris';
const NEW_YORK = 'America/New_York';
// Sunday 8 November 2026: the update started at 15:00 in Paris, and its cut-off is at 20:00.
const WAITS_AT = nov(8, 15, 30);
const LATE_AT = nov(8, 19, 5);
const NEXT_START = nov(9, 14);
// Saturday 7 November 2026, 13:30 in Paris.
const REFRESH = nov(7, 12, 30);

/** An update that waits, whose next probe is at 17:00 in Paris. */
const waiting = (probes: number, lastRefreshAt: EpochMs | null): DailyUpdateState => ({
  kind: 'waiting',
  lastRefreshAt,
  probes,
  nextProbeAt: nov(8, 16),
  cutoffAt: nov(8, 19),
});

/** A day that ended "source late". */
const late = (nextAttemptAt: EpochMs, lastRefreshAt: EpochMs | null): DailyUpdateState => ({
  kind: 'late',
  lastRefreshAt,
  nextAttemptAt,
});

/** The line at `at`, in Paris with the update starting at 15:00 unless `changes` says otherwise. */
const lineOf = (
  state: DailyUpdateState,
  at: EpochMs,
  changes: Readonly<{ zone?: string; startTime?: string }> = {},
) => dailyUpdateLine(state, { at, zone: PARIS, startTime: '15:00', ...changes });

describe('dailyUpdateLine', () => {
  it.each([
    [0, '0 probes'],
    [1, '1 probe'],
    [5, '5 probes'],
  ])(
    '[CL-TRV-23] says that the update waits, with the last refresh and %i probes made',
    (probes, text) => {
      expect(lineOf(waiting(probes, REFRESH), WAITS_AT)).toBe(
        `Statistics: waiting for the source's daily refresh (last refresh Sat 7 Nov 2026, 13:30, ${text}); next probe about Sun 8 Nov 2026, 17:00; cut-off at Sun 8 Nov 2026, 20:00`,
      );
    },
  );

  it.each([
    [0, '0 probes'],
    [1, '1 probe'],
    [5, '5 probes'],
  ])(
    '[CL-TRV-23] says that the update waits when no refresh was seen yet, with %i probes made',
    (probes, text) => {
      expect(lineOf(waiting(probes, null), WAITS_AT)).toBe(
        `Statistics: waiting for the source's daily refresh (no refresh seen yet, ${text}); next probe about Sun 8 Nov 2026, 17:00; cut-off at Sun 8 Nov 2026, 20:00`,
      );
    },
  );

  it.each([
    [
      'with the last refresh',
      REFRESH,
      "Last night's games not yet published by the source (last refresh Sat 7 Nov 2026, 13:30); next attempt tomorrow at 15:00",
    ],
    [
      'with no refresh seen yet',
      null,
      "Last night's games not yet published by the source (no refresh seen yet); next attempt tomorrow at 15:00",
    ],
  ])(
    '[CL-TRV-23] says after a late day that the next attempt is tomorrow, %s',
    (_case, refresh, text) => {
      expect(lineOf(late(NEXT_START, refresh), LATE_AT)).toBe(text);
    },
  );

  it.each([
    ['later today, after a run started by hand in the morning', nov(9, 9)],
    ['today, once midnight has passed', nov(8, 23)],
    ['past, days later', nov(12, 9)],
    // The day before the eve of the attempt, when "tomorrow" is not yet true.
    ['the day after tomorrow', nov(7, 9)],
  ])(
    '[CL-TRV-23] [CL-TRV-30] gives the instant of the next attempt when it is %s, and never says "tomorrow" nor "last night"',
    (_case, at) => {
      expect(lineOf(late(NEXT_START, REFRESH), at)).toBe(
        'The last statistics update found its games not yet published by the source (last refresh Sat 7 Nov 2026, 13:30); next attempt due Mon 9 Nov 2026, 15:00',
      );
      expect(lineOf(late(NEXT_START, null), at)).toBe(
        'The last statistics update found its games not yet published by the source (no refresh seen yet); next attempt due Mon 9 Nov 2026, 15:00',
      );
    },
  );

  it('[CL-TRV-23] judges "tomorrow" in the zone of the owner: one instant is today in Paris and tomorrow in New York', () => {
    // 00:30 on the 9th in Paris, 18:30 on the 8th in New York.
    const at = nov(8, 23, 30);

    expect(lineOf(late(NEXT_START, REFRESH), at)).toBe(
      'The last statistics update found its games not yet published by the source (last refresh Sat 7 Nov 2026, 13:30); next attempt due Mon 9 Nov 2026, 15:00',
    );
    expect(lineOf(late(NEXT_START, REFRESH), at, { zone: NEW_YORK, startTime: '09:00' })).toBe(
      "Last night's games not yet published by the source (last refresh Sat 7 Nov 2026, 07:30); next attempt tomorrow at 09:00",
    );
  });

  it('[CL-TRV-23] gives the start time that the owner changed', () => {
    const state = late(nov(9, 15, 45), null);

    expect(lineOf(state, LATE_AT, { startTime: '16:45' })).toBe(
      "Last night's games not yet published by the source (no refresh seen yet); next attempt tomorrow at 16:45",
    );
  });
});
