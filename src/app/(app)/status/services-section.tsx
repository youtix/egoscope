import { activeLot } from '@/lib/env';
import { serviceStatuses } from '@/lib/incidents';
import { Card } from '@/lib/ui';
import { sentence, valueLabel } from '@/lib/wording';

import { openIncidents, triggerReading } from './queries';
import { ServiceStatusPill } from './service-status-pill';

import type { Lot } from '@/lib/env';
import type { ServiceRole } from '@/lib/incidents';
import type { ReactNode } from 'react';

const LOT_2: Lot = 2;

// The services that only Lot 2 uses: an installation of Lot 1 has no state to show for them
// (CL-TRV-33).
const LOT_2_SERVICES: ReadonlySet<ServiceRole> = new Set<ServiceRole>([
  'language_model',
  'news_feeds',
  'notifications',
]);

/**
 * The services on the status screen (TRV-46, CL-TRV-33): each one that the active lot uses,
 * with the status that the open incidents give it, the hidden ones included. The task trigger
 * has the status of its own section, unknown while the runtime cache fails.
 */
export async function ServicesSection(): Promise<ReactNode> {
  const [open, { trigger }] = await Promise.all([openIncidents(), triggerReading()]);
  const lot = activeLot();
  const lines = serviceStatuses(open).filter(
    ({ service }) => lot === LOT_2 || !LOT_2_SERVICES.has(service),
  );
  return (
    <Card title={sentence('crossCutting.statusServices')}>
      <ul className="flex flex-col gap-3">
        {lines.map(({ service, status }) => (
          <li key={service} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <span>{valueLabel('ServiceRole', service)}</span>
            <ServiceStatusPill status={service === 'trigger_service' ? trigger : status} />
          </li>
        ))}
      </ul>
    </Card>
  );
}
