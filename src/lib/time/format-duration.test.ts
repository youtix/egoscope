import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { addDays } from './calendar-date';
import { formatDuration, formatRelative, formatTimeRemaining } from './format-duration';
import { toEpochMs } from './instant';
import { endOfLocalDay, gameDay, gameDayStart, startOfLocalDay, userDay } from './zones';

import type { EpochMs } from './instant';

const SECOND_MS = 1000;
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const TIP_OFF = toEpochMs(Date.UTC(2026, 10, 18, 0, 30));

describe('formatDuration', () => {
  it.each([
    [0, 'less than 1 min'],
    [59 * SECOND_MS, 'less than 1 min'],
    [MINUTE_MS, '1 min'],
    [12 * MINUTE_MS + 59 * SECOND_MS, '12 min'],
    [59 * MINUTE_MS, '59 min'],
    [HOUR_MS, '1 h'],
    [3 * HOUR_MS + 5 * MINUTE_MS, '3 h 05'],
    [3 * HOUR_MS + 20 * MINUTE_MS, '3 h 20'],
    [25 * HOUR_MS + 50 * MINUTE_MS, '25 h 50'],
    [42 * HOUR_MS, '42 h'],
    [47 * HOUR_MS + 59 * MINUTE_MS, '47 h 59'],
    [2 * DAY_MS, '2 days'],
    [3 * DAY_MS + 23 * HOUR_MS, '3 days'],
  ])('shows %d ms as "%s", each unit rounded down', (durationMs, shown) => {
    expect(formatDuration(durationMs)).toBe(shown);
  });

  it.each([-1, NaN, Infinity])('throws for %d, which is no duration', (durationMs) => {
    expect(() => formatDuration(durationMs)).toThrow('Not a duration in milliseconds');
  });
});

describe('formatRelative', () => {
  it.each([
    [3 * HOUR_MS + 20 * MINUTE_MS, 'in 3 h 20'],
    [42 * HOUR_MS, 'in 42 h'],
    [30 * SECOND_MS, 'in less than 1 min'],
    [0, 'less than 1 min ago'],
    [-12 * MINUTE_MS, '12 min ago'],
    [-3 * DAY_MS, '3 days ago'],
  ])('shows an instant %d ms from now as "%s", without a zone', (fromNowMs, shown) => {
    expect(formatRelative(toEpochMs(TIP_OFF + fromNowMs), TIP_OFF)).toBe(shown);
  });
});

const PARIS = 'Europe/Paris';
const NEW_YORK = 'America/New_York';
const HONOLULU = 'Pacific/Honolulu';
const KIRITIMATI = 'Pacific/Kiritimati';
const ZONES = [
  PARIS,
  NEW_YORK,
  'America/Los_Angeles',
  HONOLULU,
  KIRITIMATI,
  'Asia/Tokyo',
  'Australia/Sydney',
  'UTC',
];
const MAX_DAYS_AHEAD = 60;
const YEAR = 2026;

// An instant of 2026, as an offset from 00:00 UTC of its day.
function utc(month: number, day: number, offsetMs = 0): EpochMs {
  return toEpochMs(Date.UTC(YEAR, month - 1, day) + offsetMs);
}

function remainingOf(scheduledStartAt: EpochMs, isStartTimeTbd: boolean) {
  return (reference: EpochMs, zone: string) =>
    formatTimeRemaining({ scheduledStartAt, isStartTimeTbd }, reference, zone);
}

// The days that a text of a game whose time is to be determined counts.
function daysOf(text: string | null): number {
  if (text === 'today') {
    return 0;
  }
  if (text === 'tomorrow') {
    return 1;
  }
  const match = /^in (\d+) days$/u.exec(text ?? '');
  if (match?.[1] === undefined) {
    throw new RangeError(`Not a count of days: ${String(text)}.`);
  }
  return Number(match[1]);
}

describe('formatTimeRemaining, a set time', () => {
  const remaining = remainingOf(TIP_OFF, false);

  it.each(['UTC', PARIS, HONOLULU])(
    '[CL-IHM-04] writes the relative time to a start that is ahead, in %s',
    (zone) => {
      expect(remaining(toEpochMs(TIP_OFF - 3 * HOUR_MS - 20 * MINUTE_MS), zone)).toBe('in 3 h 20');
      expect(remaining(toEpochMs(TIP_OFF - 3 * DAY_MS), zone)).toBe('in 3 days');
      expect(remaining(toEpochMs(TIP_OFF - 1), zone)).toBe('in less than 1 min');
    },
  );

  it.each(['UTC', PARIS, HONOLULU])(
    '[TRV-69] gives null at the start and after it, in %s',
    (zone) => {
      expect(remaining(TIP_OFF, zone)).toBeNull();
      expect(remaining(toEpochMs(TIP_OFF + MINUTE_MS), zone)).toBeNull();
    },
  );
});

describe('formatTimeRemaining, a time to be determined', () => {
  const remaining = remainingOf(utc(11, 19, 5 * HOUR_MS), true);

  it.each([
    [PARIS, utc(11, 17, 23 * HOUR_MS - 1), 'in 2 days'],
    [PARIS, utc(11, 17, 23 * HOUR_MS), 'tomorrow'],
    [PARIS, utc(11, 18, 23 * HOUR_MS), 'today'],
    [PARIS, utc(11, 19, 5 * HOUR_MS - 1), 'today'],
    [NEW_YORK, utc(11, 18, 5 * HOUR_MS - 1), 'in 2 days'],
    [NEW_YORK, utc(11, 18, 5 * HOUR_MS), 'tomorrow'],
    [NEW_YORK, utc(11, 19, 5 * HOUR_MS - 1), 'tomorrow'],
    [KIRITIMATI, utc(11, 18, 10 * HOUR_MS - 1), 'tomorrow'],
    [KIRITIMATI, utc(11, 18, 10 * HOUR_MS), 'today'],
    [HONOLULU, utc(11, 18, 10 * HOUR_MS - 1), 'in 2 days'],
    [HONOLULU, utc(11, 18, 10 * HOUR_MS), 'tomorrow'],
  ])(
    "[CL-BKT-24] [STA-31] [CL-STA-14] counts the days from the owner's day in %s at %d",
    (zone, reference, shown) => {
      expect(remaining(reference, zone)).toBe(shown);
    },
  );

  it.each([PARIS, NEW_YORK, KIRITIMATI, HONOLULU])(
    '[TRV-69] gives null at the deemed start, 00:00 US Eastern time, in %s',
    (zone) => {
      expect(remaining(utc(11, 19, 5 * HOUR_MS), zone)).toBeNull();
      expect(remaining(utc(11, 19, 5 * HOUR_MS + 1), zone)).toBeNull();
    },
  );

  const springStart = utc(3, 9, 4 * HOUR_MS);
  const fallStart = utc(11, 2, 5 * HOUR_MS);

  it.each([
    [utc(3, 8, 5 * HOUR_MS - 1), 'in 2 days'],
    [utc(3, 8, 5 * HOUR_MS + 30 * MINUTE_MS), 'tomorrow'],
    [utc(3, 9, 4 * HOUR_MS - 1), 'tomorrow'],
    [utc(3, 9, 4 * HOUR_MS), null],
  ])(
    '[TRV-72] counts calendar days, not hours, on the 23-hour day of the spring clock change (reference %d)',
    (reference, shown) => {
      expect(remainingOf(springStart, true)(reference, NEW_YORK)).toBe(shown);
    },
  );

  it.each([
    [utc(11, 1, 4 * HOUR_MS - 1), 'in 2 days'],
    [utc(11, 1, 4 * HOUR_MS + 30 * MINUTE_MS), 'tomorrow'],
    [utc(11, 2, 5 * HOUR_MS - 1), 'tomorrow'],
    [utc(11, 2, 5 * HOUR_MS), null],
  ])(
    '[TRV-72] counts calendar days, not hours, on the 25-hour day of the fall clock change (reference %d)',
    (reference, shown) => {
      expect(remainingOf(fallStart, true)(reference, NEW_YORK)).toBe(shown);
    },
  );
});

const ZONE_NAMES = fc.constantFrom(...ZONES);
const anyReference = fc
  .integer({ min: Date.UTC(2026, 0, 1), max: Date.UTC(2027, 11, 31) })
  .map((ms) => toEpochMs(ms));
const anyDaysAhead = fc.integer({ min: 0, max: MAX_DAYS_AHEAD });
const anyOffset = fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true });
const anyDelay = fc.integer({ min: 1, max: 90 * DAY_MS });

// The deemed start of a game `daysAhead` days after the owner's day of `reference`.
function deemedStartAfter(reference: EpochMs, zone: string, daysAhead: number): EpochMs {
  return gameDayStart(addDays(userDay(reference, zone), daysAhead));
}

function expectedWords(daysAhead: number): string {
  return ['today', 'tomorrow'][daysAhead] ?? `in ${String(daysAhead)} days`;
}

describe('formatTimeRemaining, properties', () => {
  it('[CL-IHM-04] [TRV-69] writes a set time as formatRelative does, or gives null from its start on', () => {
    const anyDelta = fc.oneof(fc.constant(0), fc.integer({ min: -10 * DAY_MS, max: 10 * DAY_MS }));
    fc.assert(
      fc.property(
        fc.record({ reference: anyReference, delta: anyDelta, zone: ZONE_NAMES }),
        ({ reference, delta, zone }) => {
          const start = toEpochMs(reference + delta);
          expect(remainingOf(start, false)(reference, zone)).toBe(
            start > reference ? formatRelative(start, reference) : null,
          );
        },
      ),
    );
  });

  it("[CL-BKT-24] [TRV-72] counts n days from the owner's day to a game n days later, never hours", () => {
    fc.assert(
      fc.property(
        fc.record({ reference: anyReference, zone: ZONE_NAMES, daysAhead: anyDaysAhead }),
        ({ reference, zone, daysAhead }) => {
          const start = deemedStartAfter(reference, zone, daysAhead);
          expect(remainingOf(start, true)(reference, zone)).toBe(
            reference < start ? expectedWords(daysAhead) : null,
          );
        },
      ),
    );
  });

  it("[TRV-72] writes the same text at every instant of one owner's day before the deemed start", () => {
    fc.assert(
      fc.property(
        fc.record({
          reference: anyReference,
          zone: ZONE_NAMES,
          daysAhead: anyDaysAhead,
          first: anyOffset,
          second: anyOffset,
        }),
        ({ reference, zone, daysAhead, first, second }) => {
          const day = userDay(reference, zone);
          const from = startOfLocalDay(day, zone);
          const length = endOfLocalDay(day, zone) - from;
          const start = deemedStartAfter(reference, zone, daysAhead);
          const early = toEpochMs(from + Math.floor(first * length));
          const late = toEpochMs(from + Math.floor(second * length));
          fc.pre(early < start && late < start);
          const remaining = remainingOf(start, true);
          expect(remaining(early, zone)).toBe(remaining(late, zone));
        },
      ),
    );
  });

  it('[CL-BKT-24] [TRV-72] never reads more days as the reference moves forward', () => {
    fc.assert(
      fc.property(
        fc.record({ basis: anyReference, zone: ZONE_NAMES, first: anyDelay, second: anyDelay }),
        ({ basis, zone, first, second }) => {
          const start = gameDayStart(gameDay(basis));
          const earlier = toEpochMs(start - Math.max(first, second));
          const later = toEpochMs(start - Math.min(first, second));
          const remaining = remainingOf(start, true);
          expect(daysOf(remaining(later, zone))).toBeLessThanOrEqual(
            daysOf(remaining(earlier, zone)),
          );
        },
      ),
    );
  });
});
