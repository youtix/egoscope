import { sentence } from '@/lib/wording';

import type { TypeDetail } from '@/lib/taxonomy';

/** What the empty state of a type without a trend says, and whether it offers a backtest. */
type NoTrendState = Readonly<{ title: string; reason: string; canRequestBacktest: boolean }>;

/**
 * Why a type has no trend, and whether a backtest can give it one: only a validated research
 * type, since a proposed, rejected or withdrawn type serves no calculation and a
 * calendar-derived type takes its events from the calendar (SEN-19, BKT-02, CL-BKT-03).
 */
export function noTrendState(type: TypeDetail): NoTrendState {
  const noTrend = (reason: string): NoTrendState => ({
    title: sentence('sensitivity.noTrendForType'),
    reason,
    canRequestBacktest: false,
  });
  switch (type.status) {
    case 'proposed': {
      return noTrend(sentence('sensitivity.noTrendProposed'));
    }
    case 'rejected': {
      return noTrend(sentence('sensitivity.noTrendRejected'));
    }
    case 'withdrawn': {
      return noTrend(sentence('sensitivity.noTrendWithdrawn'));
    }
    case 'validated': {
      const isResearchType = type.calendarDerivation === null;
      return {
        title: sentence('sensitivity.noCaseForType'),
        reason: isResearchType
          ? sentence('sensitivity.noCaseForTypeReason')
          : sentence('sensitivity.noCaseForCalendarTypeReason'),
        canRequestBacktest: isResearchType,
      };
    }
  }
}
