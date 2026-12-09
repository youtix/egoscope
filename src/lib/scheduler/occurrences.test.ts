import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { firstOccurrenceAfter, latestTimedAtOrBefore } from './occurrences';

import type { TaskSchedule } from './types';
import type { ParamReader } from '@/lib/params';

/** An instant of November 2026 in UTC, by its day, its hour and its minute. */
const nov = (day: number, hour: number, minute = 0) =>
  toEpochMs(Date.UTC(2026, 10, day, hour, minute));

// The schedules of these tests give their times without reading a parameter.
const params: ParamReader = {
  get: () => {
    throw new Error('A schedule of this test read a parameter.');
  },
};
const where = { params, timeZone: 'Europe/Paris' };

// Each day at 04:00 in Paris, 03:00 UTC, and on Tuesdays at 23:00 in Paris, 22:00 UTC.
const daily: TaskSchedule = { kind: 'daily', times: () => ['04:00'] };
const weekly: TaskSchedule = {
  kind: 'weekly',
  occurrence: () => ({ weekday: 'tuesday', time: '23:00' }),
};

describe('the latest occurrence of the timed schedules', () => {
  it("[TRV-27] [CL-TRV-08] is the later of two timed schedules' latest occurrences, whichever comes first in the list, and none without a timed schedule", () => {
    const chained: TaskSchedule = { kind: 'chained', after: ['statistics-update'] };
    const computed: TaskSchedule = {
      kind: 'computed',
      nextDueAt: async () => {
        await Promise.resolve();
        return nov(24, 10);
      },
    };
    // Tuesday 24 November 2026 at 23:30 in Paris, Wednesday the 25th at 04:30, and Tuesday the
    // 24th a minute before 23:00, when the weekly schedule's latest occurrence is the 17th's.
    expect([
      latestTimedAtOrBefore([daily, weekly], nov(24, 22, 30), where),
      latestTimedAtOrBefore([weekly, daily], nov(24, 22, 30), where),
      latestTimedAtOrBefore([daily, weekly], nov(25, 3, 30), where),
      latestTimedAtOrBefore([weekly, daily], nov(25, 3, 30), where),
      latestTimedAtOrBefore([weekly, daily], nov(24, 21, 59), where),
      latestTimedAtOrBefore([weekly], nov(24, 21, 59), where),
      latestTimedAtOrBefore([chained, computed], nov(25, 3, 30), where),
    ]).toStrictEqual([
      nov(24, 22),
      nov(24, 22),
      nov(25, 3),
      nov(25, 3),
      nov(24, 3),
      nov(17, 22),
      null,
    ]);
  });
});

describe('the first occurrence after an instant', () => {
  it("[TRV-27] [CL-TRV-18] is the next one after an instant that is itself an occurrence, in the owner's zone", () => {
    const local = { times: ['04:00'], weekday: 'every_day' } as const;
    const justBefore = toEpochMs(nov(25, 3) - 1);
    expect([
      firstOccurrenceAfter(nov(25, 3), local, 'Europe/Paris'),
      firstOccurrenceAfter(justBefore, local, 'Europe/Paris'),
    ]).toStrictEqual([nov(26, 3), nov(25, 3)]);
  });
});
