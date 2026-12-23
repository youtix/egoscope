import { formatInstant } from '@/lib/time';
import { Banner, StatusPill } from '@/lib/ui';
import { sentence, valueLabel } from '@/lib/wording';

import type { CalculationValues, TrendDetail } from '@/lib/sensitivity';
import type { ReactNode } from 'react';

/** What the notices and the warnings read of a trend. */
type NotedTrend = Pick<TrendDetail, 'notices' | 'warnings'> &
  Readonly<{ values: Pick<CalculationValues, 'computedAt'> }>;

/**
 * The state of a trend's values and its permanent warning (IHM-48, SEN-19, SEN-36,
 * CL-SEN-13, CL-SEN-16): archived for a withdrawn type; a recalculation or a wait for
 * statistics, beside the date of the last complete values, in the owner's `zone`, which stay
 * shown and are never presented as final; and the criterion switched off for the type.
 */
export function TrendNotices({
  trend: { notices, values, warnings },
  zone,
}: Readonly<{ trend: NotedTrend; zone: string }>): ReactNode {
  const isRecalculating = notices.includes('recalculating');
  const isAwaitingStatistics = notices.includes('awaiting_statistics');
  return (
    <>
      {notices.includes('archived') && <StatusPill label={sentence('sensitivity.archived')} />}
      {isRecalculating && (
        <StatusPill label={sentence('sensitivity.recalculationInProgress')} tone="info" />
      )}
      {isAwaitingStatistics && (
        <StatusPill label={sentence('sensitivity.awaitingStatistics')} tone="info" />
      )}
      {(isRecalculating || isAwaitingStatistics) && (
        <p className="text-sm text-ink-muted">
          {sentence('sensitivity.lastCompleteValuesOf', {
            date: formatInstant(values.computedAt, zone, 'short'),
          })}
        </p>
      )}
      {warnings
        .filter((warning) => warning.kind === 'confounder_not_separable')
        .map((warning) => (
          <Banner
            key={warning.kind}
            tone="warning"
            message={sentence('sensitivity.criterionSwitchedOff', {
              criterion: valueLabel('DoubtfulCaseCriterion', warning.criterion),
            })}
          />
        ))}
    </>
  );
}
