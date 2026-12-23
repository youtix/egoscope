import { sentence, valueLabel } from '@/lib/wording';

import { requestDeadlineShortText } from './request-deadline';

import type { AttachedEvent } from '@/lib/backtests';
import type { EpochMs } from '@/lib/time';

/** The strings of the line of a detected event attached to a backtest request. */
export type AttachedEventText = Readonly<{
  /** The text of the link to the event's page: its type and its description. */
  link: string;
  /** "Upcoming" or "Played"; null while no expected game is known. */
  timing: string | null;
  /** That the backtest comes after the game, once the measured game was played; else null. */
  mention: string | null;
  /** The measured game, or why none is known. */
  game: string;
  /** The time remaining before the game; null once it started or while none is known. */
  timeRemaining: string | null;
}>;

/**
 * The line of a detected event attached to a backtest request at the instant `at`, in the
 * owner's zone `zone` (BKT-18, CL-BKT-23, CL-BKT-24, CL-IHM-04), for the screens that list
 * them: its link, whether its measured game is upcoming or played, with the mention that the
 * backtest comes after the game once played, the game in the short form and the time
 * remaining before it; without a known game, why there is none, with neither timing nor time.
 * The timing is the one that the read gave the event, never judged again here.
 */
export function attachedEventText(
  event: AttachedEvent,
  at: EpochMs,
  zone: string,
): AttachedEventText {
  const { deadline, timeRemaining } = requestDeadlineShortText(event.expectedGame, at, zone);
  return {
    link: `${event.eventType.name}: ${event.description}`,
    timing: event.timing === null ? null : valueLabel('MeasuredGameTiming', event.timing),
    mention: event.timing === 'played' ? sentence('backtests.backtestAfterGame') : null,
    game: deadline,
    timeRemaining,
  };
}
