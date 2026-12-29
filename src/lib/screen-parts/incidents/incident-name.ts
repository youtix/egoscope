import { valueLabel } from '@/lib/wording';

import type { OpenIncident } from '@/lib/incidents';

/**
 * The name of an incident, as every screen writes it: the label of its kind and, for one that
 * holds a service, as a quota incident does, that service after a dash (IHM-20, TRV-45,
 * CL-TRV-11).
 */
export function incidentName({
  kind,
  serviceRole,
}: Pick<OpenIncident, 'kind' | 'serviceRole'>): string {
  const name = valueLabel('IncidentKind', kind);
  return serviceRole === null ? name : `${name} — ${valueLabel('ServiceRole', serviceRole)}`;
}
