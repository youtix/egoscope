import { formatDate, userDay } from '@/lib/time';
import { sentence } from '@/lib/wording';

import type { TypeCoverageEntry } from '@/lib/backtests';
import type { ReactNode } from 'react';

/**
 * Why a line of the profiles block has no profile (IHM-56): no event found by the backtest
 * that last covered the type; no case yet, with its reason, for a type that the coverage
 * never lists, a calendar-derived one, which no backtest fills (CL-BKT-03); and nothing for a
 * type not covered, whose warning speaks.
 */
export function NoProfile({
  entry,
  timeZone,
}: Readonly<{ entry: TypeCoverageEntry | undefined; timeZone: string }>): ReactNode {
  if (entry === undefined) {
    return (
      <>
        <p>{sentence('sensitivity.noCaseForType')}</p>
        <p className="text-sm text-ink-muted">
          {sentence('sensitivity.noCaseForCalendarTypeReason')}
        </p>
      </>
    );
  }
  const [lastImportAt] = entry.coveredPeriods
    .map((period) => period.recordedAt)
    .toSorted((left, right) => right - left);
  if (lastImportAt === undefined) {
    return null;
  }
  const date = formatDate(userDay(lastImportAt, timeZone));
  return <p className="first-letter:uppercase">{sentence('interface.noEventOfType', { date })}</p>;
}
