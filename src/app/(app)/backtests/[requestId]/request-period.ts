import { formatDate, toIsoDate } from '@/lib/time';
import { sentence } from '@/lib/wording';

/**
 * The period of a requested type as the request's screen writes it: from its start to its
 * end, both included, or from the player's first NBA game when its date is unknown, which
 * a null start means (IHM-27, CL-BKT-05).
 */
export function periodText(startOn: string | null, endOn: string): string {
  const end = formatDate(toIsoDate(endOn));
  return startOn === null
    ? sentence('backtests.requestPeriodFromFirstGame', { end })
    : sentence('backtests.requestPeriod', { start: formatDate(toIsoDate(startOn)), end });
}
