// The labels of the stored values that the event page shows, from the glossary's sets
// (section 4.1), as `valueLabel` of `@/lib/wording` reads them (IHM-15, IHM-67).
import { valueLabel } from '@/lib/wording';

import type { CorrectionEntry, DerivedGame } from './queries';
import type { ContextIndicationOrigin, EventRow } from '@/lib/events';

/** The glossary's EventOrigin labels. */
export const ORIGIN_LABELS: Readonly<Record<EventRow['origin'], string>> = {
  historical: valueLabel('EventOrigin', 'historical'),
  detected: valueLabel('EventOrigin', 'detected'),
  calendar: valueLabel('EventOrigin', 'calendar'),
};

/** The glossary's DatePrecision labels. */
export const PRECISION_LABELS: Readonly<
  Record<NonNullable<EventRow['referenceDatePrecision']>, string>
> = {
  exact: valueLabel('DatePrecision', 'exact'),
  approximate: valueLabel('DatePrecision', 'approximate'),
  none: valueLabel('DatePrecision', 'none'),
};

/** The glossary's InjuryReturn and GameStakes labels, by value. */
export const INDICATION_LABELS: Readonly<
  Record<EventRow['injuryReturn'] | EventRow['gameStakes'], string>
> = {
  yes: valueLabel('InjuryReturn', 'yes'),
  no: valueLabel('InjuryReturn', 'no'),
  high: valueLabel('GameStakes', 'high'),
  normal: valueLabel('GameStakes', 'normal'),
  unknown: valueLabel('InjuryReturn', 'unknown'),
};

/** The glossary's ContextIndicationOrigin labels. */
export const INDICATION_ORIGIN_LABELS: Readonly<Record<ContextIndicationOrigin, string>> = {
  research: valueLabel('ContextIndicationOrigin', 'research'),
  classification: valueLabel('ContextIndicationOrigin', 'classification'),
  user: valueLabel('ContextIndicationOrigin', 'user'),
};

/** The glossary's GameVenue labels. */
export const VENUE_LABELS: Readonly<Record<NonNullable<DerivedGame['opponent']>['venue'], string>> =
  {
    home: valueLabel('GameVenue', 'home'),
    away: valueLabel('GameVenue', 'away'),
  };

/** The glossary's EventCorrectionField label of `field` (IHM-67, CL-DSN-15). */
export function correctionFieldLabel(field: CorrectionEntry['field']): string {
  return valueLabel('EventCorrectionField', field);
}
