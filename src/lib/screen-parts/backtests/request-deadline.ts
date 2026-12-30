import { formatGameTime, formatTimeRemaining } from '@/lib/time';
import { sentence, valueLabel } from '@/lib/wording';

import type { RequestDeadline } from '@/lib/backtests';
import type { DisplayForm, EpochMs, TipOff } from '@/lib/time';

/** A deadline that names no game: no game scheduled, or a schedule that cannot tell (STA-26, CL-STA-28). */
type NoGameDeadline = Exclude<RequestDeadline, Readonly<{ kind: 'game' }>>;

/**
 * The deadline of a request to do as a screen shows it (BKT-16, CL-BKT-24): the next game
 * of its player, by its scheduled start and whether that time is to be determined, or why
 * it names no game.
 */
export type ShownDeadline = (TipOff & Readonly<{ kind: 'game' }>) | NoGameDeadline;

/** The written deadline, and its time remaining, null when there is none to show. */
export type RequestDeadlineText = Readonly<{ deadline: string; timeRemaining: string | null }>;

/**
 * What the deadline says when it names no game: "No game scheduled" with its reason
 * (STA-26), or why the schedule could not tell, which is no claim that no game is
 * scheduled (CL-STA-28).
 */
function noGameText(deadline: NoGameDeadline): string {
  switch (deadline.kind) {
    case 'no_game_scheduled': {
      return `${sentence('statistics.noGameScheduled')}: ${valueLabel('NoNextGameReason', deadline.reason)}`;
    }
    case 'schedule_not_read': {
      return sentence('backtests.requestScheduleNotRead');
    }
    case 'player_not_found': {
      return sentence('backtests.requestPlayerNotFound');
    }
  }
}

/** The instant of a display and the owner's zone, which a deadline is written at. */
type Moment = Readonly<{ at: EpochMs; zone: string }>;

/** The text of `deadline` at `moment`, its game written in the display form `form`. */
function deadlineText(
  deadline: ShownDeadline,
  form: DisplayForm,
  { at, zone }: Moment,
): RequestDeadlineText {
  if (deadline.kind !== 'game') {
    return { deadline: noGameText(deadline), timeRemaining: null };
  }
  return {
    deadline: formatGameTime(deadline, zone, form),
    timeRemaining: formatTimeRemaining(deadline, at, zone),
  };
}

/**
 * The deadline of a request to do at the instant `at`, in the owner's zone `zone` (BKT-16,
 * IHM-20, IHM-27, CL-BKT-24, CL-IHM-04): its game in full, "time TBD" for a time to be
 * determined, and the time remaining before it, which is null once the game has started;
 * or, without a game, why there is none, with no time remaining.
 */
export function requestDeadlineText(
  deadline: ShownDeadline,
  at: EpochMs,
  zone: string,
): RequestDeadlineText {
  return deadlineText(deadline, 'full', { at, zone });
}

/**
 * The same as `requestDeadlineText`, its game written in the short form, as a list of games
 * shows it under the statement of its zone (BKT-18, CL-BKT-24, CL-IHM-04, IHM-14): the
 * measured game of an event attached to a request.
 */
export function requestDeadlineShortText(
  deadline: ShownDeadline,
  at: EpochMs,
  zone: string,
): RequestDeadlineText {
  return deadlineText(deadline, 'short', { at, zone });
}
