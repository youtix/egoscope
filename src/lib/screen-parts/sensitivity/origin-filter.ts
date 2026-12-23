import { sentence, valueLabel } from '@/lib/wording';

import type { CaseGroups, CaseLine } from '@/lib/sensitivity';
import type { FilterField } from '@/lib/ui';

/** The origin of a case: historical or tracked (IHM-46, CL-VUE-13). */
export type CaseOrigin = CaseLine['origin'];

/** The parameter of the address that names the origin of the cases shown (IHM-46). */
const ORIGIN_PARAM = 'origin';

/** The origins that the filter offers, in the order of glossary section 4.1. */
const ORIGINS: readonly CaseOrigin[] = ['historical', 'tracked'];

/** A screen's address parameters, as Next.js gives them. */
export type AddressParams = Readonly<Record<string, string | string[] | undefined>>;

/**
 * The origin that the address asks for (IHM-46): the one it names once, or null, every
 * origin, for an address that names none, an empty, repeated or unknown one, which
 * applies no filter and shows no refusal.
 */
export function caseOriginOf(params: AddressParams): CaseOrigin | null {
  const value = params[ORIGIN_PARAM];
  return ORIGINS.find((origin) => origin === value) ?? null;
}

/** The choice of the filter by origin, every origin first, showing the one that applies (IHM-46). */
export function originField(origin: CaseOrigin | null): FilterField {
  return {
    kind: 'choice',
    name: ORIGIN_PARAM,
    label: sentence('sensitivity.caseOrigin'),
    options: [
      { value: '', label: sentence('sensitivity.everyOrigin') },
      ...ORIGINS.map((value) => ({ value, label: valueLabel('CaseOrigin', value) })),
    ],
    value: origin ?? '',
  };
}

/** The cases of `groups` of the origin chosen, every case for none, each group in its order (IHM-46). */
export function keepOrigin(groups: CaseGroups, origin: CaseOrigin | null): CaseGroups {
  if (origin === null) {
    return groups;
  }
  const keep = (lines: readonly CaseLine[]) => lines.filter((line) => line.origin === origin);
  return {
    measured: keep(groups.measured),
    excluded: keep(groups.excluded),
    notMeasurable: keep(groups.notMeasurable),
    awaitingGame: keep(groups.awaitingGame),
  };
}
