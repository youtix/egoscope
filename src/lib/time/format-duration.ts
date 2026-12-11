import { Temporal } from 'temporal-polyfill';

import { MS_PER_MINUTE } from './instant';
import { gameDay, userDay } from './zones';

import type { IsoDate } from './calendar-date';
import type { TipOff } from './format';
import type { EpochMs } from './instant';

const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;
// From two days on, a delay reads in days ("3 days ago"); below, in hours and
// minutes ("in 3 h 20", "25 h 50").
const HOURS_SHOWN_BELOW = 48;

/**
 * A delay, without a zone (CL-IHM-04): "less than 1 min", "12 min", "3 h 20",
 * "42 h", then whole days from two days on, "3 days". Each unit is rounded
 * down. Throws a RangeError for a negative or infinite duration: that is a bug.
 */
export function formatDuration(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs < 0) {
    throw new RangeError(`Not a duration in milliseconds: ${String(durationMs)}.`);
  }
  const minutes = Math.floor(durationMs / MS_PER_MINUTE);
  if (minutes < 1) {
    return 'less than 1 min';
  }
  if (minutes < MINUTES_PER_HOUR) {
    return `${String(minutes)} min`;
  }
  const hours = Math.floor(minutes / MINUTES_PER_HOUR);
  if (hours >= HOURS_SHOWN_BELOW) {
    return `${String(Math.floor(hours / HOURS_PER_DAY))} days`;
  }
  const rest = minutes % MINUTES_PER_HOUR;
  return rest === 0 ? `${String(hours)} h` : `${String(hours)} h ${String(rest).padStart(2, '0')}`;
}

/**
 * How far `instant` is from `reference`, usually now, without a zone
 * (CL-IHM-04): "in 3 h 20" ahead of it, "12 min ago" behind it.
 */
export function formatRelative(instant: EpochMs, reference: EpochMs): string {
  const delta = instant - reference;
  const length = formatDuration(Math.abs(delta));
  return delta > 0 ? `in ${length}` : `${length} ago`;
}

function wholeDaysBetween(from: IsoDate, to: IsoDate): number {
  return Temporal.PlainDate.from(from).until(Temporal.PlainDate.from(to)).days;
}

// A game whose time is to be determined is shown in whole days only (CL-BKT-24).
function formatDaysRemaining(days: number): string {
  if (days === 0) {
    return 'today';
  }
  return days === 1 ? 'tomorrow' : `in ${String(days)} days`;
}

/**
 * The time remaining before a game, written once for every screen (ALE-15,
 * BKT-16, BKT-18, IHM-20, IHM-27). `null` once the game has started, that is
 * when its `scheduledStartAt` is at or before `reference` (TRV-69, CL-BKT-23):
 * the screen decides what it shows then. A set time ahead of `reference` reads
 * as `formatRelative` writes it, without a zone (CL-IHM-04): "in 3 h 20", "in 3
 * days". A time to be determined, whose `scheduledStartAt` is the deemed start,
 * 00:00 US Eastern time on its day (STA-31, CL-STA-14), reads in whole days,
 * never in hours: "today", "tomorrow", "in 4 days" (CL-BKT-24), counted on the
 * calendar from the owner's day in `zone` to the game's US day (TRV-72), so
 * that a day of clock change still counts one day. A request screen passes its
 * deadline and the instant of its read here and ignores the engine's
 * `daysRemaining`.
 */
export function formatTimeRemaining(
  tipOff: TipOff,
  reference: EpochMs,
  zone: string,
): string | null {
  const start = tipOff.scheduledStartAt;
  if (start <= reference) {
    return null;
  }
  if (!tipOff.isStartTimeTbd) {
    return formatRelative(start, reference);
  }
  return formatDaysRemaining(wholeDaysBetween(userDay(reference, zone), gameDay(start)));
}
