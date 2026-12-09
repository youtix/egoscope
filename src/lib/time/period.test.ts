import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { compareIsoDates, toIsoDate } from './calendar-date';
import { toEpochMs } from './instant';
import { parsePeriod, periodInstants } from './period';
import { userDay } from './zones';

import type { IsoDate } from './calendar-date';
import type { EpochMs } from './instant';
import type { DatePeriod, InstantPeriod } from './period';

const PARIS = 'Europe/Paris';
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const HOURS_OF_SPRING_CHANGE = 23;
const HOURS_OF_AUTUMN_CHANGE = 25;

const utc = (text: string): EpochMs => toEpochMs(Date.parse(text));
const day = (text: string): IsoDate => toIsoDate(text);
const isoDateOf = (dayNumber: number): IsoDate =>
  toIsoDate(new Date(dayNumber * DAY_MS).toISOString().slice(0, 10));
/** The first and the last millisecond of a period whose two bounds are closed. */
function closedRange(instants: InstantPeriod): readonly [EpochMs, EpochMs] {
  if (instants.from === null || instants.to === null) {
    throw new Error('A closed period has two instants.');
  }
  return [instants.from, toEpochMs(instants.to - 1)];
}

/** How many hours a closed period lasts. */
function hoursOf(instants: InstantPeriod): number {
  const [first, last] = closedRange(instants);
  return (last + 1 - first) / HOUR_MS;
}

/** Two days, the earlier first. */
const ordered = (one: string, other: string): readonly [string, string] =>
  one <= other ? [one, other] : [other, one];

const period = (from: string | null, to: string | null): DatePeriod => ({
  from: from === null ? null : day(from),
  to: to === null ? null : day(to),
});

describe('parsePeriod', () => {
  it.each([
    ['both bounds', { from: '2026-11-18', to: '2026-11-20' }, period('2026-11-18', '2026-11-20')],
    ['the start alone', { from: '2026-11-18', to: '' }, period('2026-11-18', null)],
    ['the end alone', { to: '2026-11-20' }, period(null, '2026-11-20')],
    ['no bound', {}, period(null, null)],
    ['two empty bounds', { from: '', to: '' }, period(null, null)],
    [
      'the same day twice',
      { from: '2026-11-18', to: '2026-11-18' },
      period('2026-11-18', '2026-11-18'),
    ],
  ])('[TRV-72] reads %s, both days included', (_case, params, expected) => {
    expect(parsePeriod(params)).toStrictEqual({ ok: true, period: expected });
  });

  it.each([
    ['a day that does not exist', '2026-02-30', 'nonexistent'],
    ['a date written the French way', '18/11/2026', 'malformed'],
    ['a date after a space', ' 2026-11-18', 'malformed'],
    ['a repeated parameter', ['2026-11-18', '2026-11-19'], 'malformed'],
    ['a list of one date', ['2026-11-18'], 'malformed'],
  ])('[TRV-72] refuses %s as either bound', (_case, value, kind) => {
    expect(parsePeriod({ from: value, to: '2026-11-20' })).toStrictEqual({
      ok: false,
      error: { from: { kind } },
    });
    expect(parsePeriod({ from: '2026-11-18', to: value })).toStrictEqual({
      ok: false,
      error: { to: { kind } },
    });
  });

  it('[TRV-72] refuses an end before the start, on the end', () => {
    expect(parsePeriod({ from: '2026-11-20', to: '2026-11-18' })).toStrictEqual({
      ok: false,
      error: { to: { kind: 'before_start' } },
    });
  });

  it('[TRV-72] refuses both bounds at once', () => {
    expect(parsePeriod({ from: '18/11/2026', to: '2026-11-31' })).toStrictEqual({
      ok: false,
      error: { from: { kind: 'malformed' }, to: { kind: 'nonexistent' } },
    });
  });
});

describe('periodInstants', () => {
  it('[TRV-70] [TRV-72] runs the spring day of clock change in Paris over 23 hours', () => {
    const instants = periodInstants(period('2026-03-29', '2026-03-29'), PARIS);

    expect(instants).toStrictEqual({
      from: utc('2026-03-28T23:00:00Z'),
      to: utc('2026-03-29T22:00:00Z'),
    });
    expect(hoursOf(instants)).toBe(HOURS_OF_SPRING_CHANGE);
  });

  it('[TRV-70] [TRV-72] runs the autumn day of clock change in Paris over 25 hours', () => {
    const instants = periodInstants(period('2026-10-25', '2026-10-25'), PARIS);

    expect(instants).toStrictEqual({
      from: utc('2026-10-24T22:00:00Z'),
      to: utc('2026-10-25T23:00:00Z'),
    });
    expect(hoursOf(instants)).toBe(HOURS_OF_AUTUMN_CHANGE);
  });

  it('[TRV-72] counts the days in the zone it is given', () => {
    expect(periodInstants(period('2026-11-18', '2026-11-20'), 'America/New_York')).toStrictEqual({
      from: utc('2026-11-18T05:00:00Z'),
      to: utc('2026-11-21T05:00:00Z'),
    });
  });

  it.each([
    ['start', period(null, '2026-11-20'), { from: null, to: utc('2026-11-20T23:00:00Z') }],
    ['end', period('2026-11-18', null), { from: utc('2026-11-17T23:00:00Z'), to: null }],
    ['start and end', period(null, null), { from: null, to: null }],
  ])('[TRV-72] leaves an open %s null', (_case, open, expected) => {
    expect(periodInstants(open, PARIS)).toStrictEqual(expected);
  });

  // Days from the start of 2020 to the start of 2036, and the days on which the zones below change their clocks.
  const FIRST_DAY = 18_262;
  const LAST_DAY = 24_106;
  const CLOCK_CHANGE_DAYS = ['2026-03-08', '2026-03-29', '2026-10-04', '2026-10-25', '2026-11-01'];
  const anyDay = fc.oneof(
    fc.integer({ min: FIRST_DAY, max: LAST_DAY }).map(isoDateOf),
    fc.constantFrom(...CLOCK_CHANGE_DAYS),
  );
  const anyZone = fc.constantFrom(
    PARIS,
    'America/New_York',
    'America/Los_Angeles',
    'Australia/Sydney',
    'Asia/Kathmandu',
    'UTC',
  );

  it('[TRV-72] accepts a period exactly when it does not end before it starts', () => {
    fc.assert(
      fc.property(anyDay, anyDay, (from, to) => {
        expect(parsePeriod({ from, to }).ok).toBe(compareIsoDates(day(from), day(to)) <= 0);
      }),
    );
  });

  it('[TRV-70] [TRV-72] runs a period from the first instant of its first day to the last of its last day', () => {
    fc.assert(
      fc.property(anyDay, anyDay, anyZone, (one, other, zone) => {
        const [from, to] = ordered(one, other);
        const [first, last] = closedRange(periodInstants(period(from, to), zone));
        expect(userDay(first, zone)).toBe(from);
        expect(userDay(last, zone)).toBe(to);
        const dayBefore = userDay(toEpochMs(first - 1), zone);
        const dayAfter = userDay(toEpochMs(last + 1), zone);
        expect(compareIsoDates(dayBefore, day(from))).toBeLessThan(0);
        expect(compareIsoDates(dayAfter, day(to))).toBeGreaterThan(0);
      }),
    );
  });
});
