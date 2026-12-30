import { addDays, formatInstant, userDay } from '@/lib/time';
import { formatCount, sentence } from '@/lib/wording';

import type { DailyUpdateState } from '@/lib/games';
import type { EpochMs } from '@/lib/time';

/** What the line is written for: the instant of the screen, the owner's zone and the start time of the update in force. */
type LineContext = Readonly<{ at: EpochMs; zone: string; startTime: string }>;

type Waiting = Extract<DailyUpdateState, { kind: 'waiting' }>;
type Late = Extract<DailyUpdateState, { kind: 'late' }>;

/** While the update waits: the last refresh seen, the probes made, the next probe and the cut-off. */
function waitingLine(state: Waiting, zone: string): string {
  const values = {
    n: formatCount(state.probes),
    next: formatInstant(state.nextProbeAt, zone, 'short'),
    cutoff: formatInstant(state.cutoffAt, zone, 'short'),
  };
  return state.lastRefreshAt === null
    ? sentence('crossCutting.statusUpdateWaitingUnseen', values)
    : sentence('crossCutting.statusUpdateWaiting', {
        ...values,
        refresh: formatInstant(state.lastRefreshAt, zone, 'short'),
      });
}

/**
 * After a late day: "last night" and "tomorrow" only while the next attempt falls on the day
 * after the owner's day; otherwise, the instant of that attempt.
 */
function lateLine({ lastRefreshAt, nextAttemptAt }: Late, context: LineContext): string {
  const { at, zone, startTime: start } = context;
  const refresh = lastRefreshAt === null ? null : formatInstant(lastRefreshAt, zone, 'short');
  if (userDay(nextAttemptAt, zone) === addDays(userDay(at, zone), 1)) {
    return refresh === null
      ? sentence('crossCutting.statusUpdateLateUnseen', { start })
      : sentence('crossCutting.statusUpdateLate', { refresh, start });
  }
  const next = formatInstant(nextAttemptAt, zone, 'short');
  return refresh === null
    ? sentence('crossCutting.statusUpdateLateDatedUnseen', { next })
    : sentence('crossCutting.statusUpdateLateDated', { refresh, next });
}

/**
 * The line of the daily statistics update on the status screen (CL-TRV-23), true at any hour
 * it is read: while the update waits for its source, or after a day when the source was late.
 */
export function dailyUpdateLine(state: DailyUpdateState, context: LineContext): string {
  return state.kind === 'waiting' ? waitingLine(state, context.zone) : lateLine(state, context);
}
