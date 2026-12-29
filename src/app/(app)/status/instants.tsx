import { formatInstant, formatRelative, toEpochMs } from '@/lib/time';
import { sentence } from '@/lib/wording';

import type { StatusContext } from './queries';
import type { EpochMs } from '@/lib/time';
import type { ReactNode } from 'react';

/** The instant of the screen and the zone in which it writes its instants. */
type Moment = Pick<StatusContext, 'at' | 'zone'>;

/**
 * An instant that has passed and, beside it, the time elapsed since, "3 days ago" (TRV-32,
 * CL-TRV-02). What was recorded between the instant of the screen and its read has just passed.
 */
export function PastInstant({
  instant,
  moment,
}: Readonly<{ instant: EpochMs; moment: Moment }>): ReactNode {
  const reference = toEpochMs(Math.max(instant, moment.at));
  return (
    <span className="flex flex-wrap gap-x-2">
      <span>{formatInstant(instant, moment.zone, 'short')}</span>
      <span className="text-ink-muted">{formatRelative(instant, reference)}</span>
    </span>
  );
}

/** An instant at which work falls due: its date, or since when it is due once it has come (TRV-26, CL-TRV-08). */
export function dueInstantText(dueAt: EpochMs, moment: Moment): string {
  const date = formatInstant(dueAt, moment.zone, 'short');
  return dueAt > moment.at ? date : sentence('crossCutting.statusDueSince', { date });
}
