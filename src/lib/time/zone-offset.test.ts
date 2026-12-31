import { describe, expect, it } from 'vitest';

import { toEpochMs } from './instant';
import { offsetMinutesAt } from './zone-offset';

import type { EpochMs } from './instant';

const NEW_YORK = 'America/New_York';

const utc = (text: string): EpochMs => toEpochMs(Date.parse(text));

describe('[CL-DET-06] offsetMinutesAt', () => {
  it.each([
    ['2026-01-15T12:00:00.000Z', NEW_YORK, -300],
    ['2026-07-15T12:00:00.000Z', NEW_YORK, -240],
    ['2026-03-08T06:59:59.999Z', NEW_YORK, -300],
    ['2026-03-08T07:00:00.000Z', NEW_YORK, -240],
    ['2026-01-15T12:00:00.000Z', 'Asia/Kolkata', 330],
    ['2026-01-15T12:00:00.000Z', 'UTC', 0],
  ])('gives the offset east of UTC at %s in %s', (instant, zone, minutes) => {
    expect(offsetMinutesAt(utc(instant), zone)).toBe(minutes);
  });

  it('gives whole minutes for a local mean time, which ran seconds off them', () => {
    // New York ran 4 hours 56 minutes 2 seconds behind Greenwich until 1883.
    expect(offsetMinutesAt(utc('1870-01-01T00:00:00.000Z'), NEW_YORK)).toBe(-296);
  });

  it('throws for a zone that the time-zone database does not know', () => {
    expect(() => offsetMinutesAt(utc('2026-01-15T12:00:00.000Z'), 'Europe/Atlantis')).toThrow(
      RangeError,
    );
  });
});
