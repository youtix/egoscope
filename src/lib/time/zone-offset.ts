import { zonedDateTime } from './zones';

import type { EpochMs } from './instant';

const NANOSECONDS_PER_MINUTE = 60_000_000_000;

/**
 * The offset east of UTC, in whole minutes, that `zone`, an IANA time-zone ID such as
 * `Asia/Kolkata`, has at `instant`, which a classification request writes beside an
 * article's publication instant (CL-DET-06). Throws a RangeError for an unknown zone,
 * which validating the setting rules out.
 */
export function offsetMinutesAt(instant: EpochMs, zone: string): number {
  const { offsetNanoseconds } = zonedDateTime(instant, zone);
  // Before standard time, a zone ran some seconds off the whole minute.
  return Math.round(offsetNanoseconds / NANOSECONDS_PER_MINUTE);
}
