import { incidentName } from '@/lib/screen-parts';
import { formatInstant } from '@/lib/time';
import { Card, EmptyState, StatusPill } from '@/lib/ui';
import { formatCount, sentence } from '@/lib/wording';

import { openIncidents, statusContext } from './queries';

import type { OpenIncident } from '@/lib/incidents';
import type { ReactNode } from 'react';

/** An open incident: its name, its start and, once the owner hid it on Home, a mark that says so. */
function IncidentLine({
  incident,
  zone,
}: Readonly<{ incident: OpenIncident; zone: string }>): ReactNode {
  return (
    <li className="flex flex-col items-start gap-1">
      <h3 className="font-semibold">{incidentName(incident)}</h3>
      <p>
        {sentence('interface.todoIncidentSince', {
          date: formatInstant(incident.openedAt, zone, 'short'),
        })}
      </p>
      {incident.hiddenAt !== null && (
        <StatusPill label={sentence('crossCutting.statusIncidentHidden')} />
      )}
    </li>
  );
}

/** The open incidents, oldest first, after the number of those that the owner hid. */
function IncidentList({
  incidents,
  zone,
}: Readonly<{ incidents: readonly OpenIncident[]; zone: string }>): ReactNode {
  const hiddenCount = incidents.filter(({ hiddenAt }) => hiddenAt !== null).length;
  return (
    <>
      <p className="text-ink-muted">{sentence('crossCutting.statusIncidentsClose')}</p>
      {hiddenCount > 0 && (
        <p>{sentence('interface.hiddenIncidents', { n: formatCount(hiddenCount) })}</p>
      )}
      <ul className="flex flex-col gap-4">
        {incidents.map((incident) => (
          <IncidentLine key={incident.id} incident={incident} zone={zone} />
        ))}
      </ul>
    </>
  );
}

/**
 * The open incidents on the status screen (TRV-45, TRV-46): every one of the active lot,
 * oldest first, with its name and its start, those that the owner hid on Home marked and
 * counted. The section only reads: an incident closes by itself once its cause is gone
 * (CL-TRV-11). Of an incident, it shows nothing else, its internal key least of all (TRV-64).
 */
export async function IncidentsSection(): Promise<ReactNode> {
  const [{ zone }, incidents] = await Promise.all([statusContext(), openIncidents()]);
  return (
    <Card title={sentence('crossCutting.statusIncidents')}>
      {incidents.length === 0 ? (
        <EmptyState
          title={sentence('crossCutting.statusNoIncident')}
          reason={sentence('crossCutting.statusNoIncidentReason')}
          headingLevel="h3"
        />
      ) : (
        <IncidentList incidents={incidents} zone={zone} />
      )}
    </Card>
  );
}
