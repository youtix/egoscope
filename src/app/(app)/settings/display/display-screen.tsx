import 'server-only';

import { formatInstant } from '@/lib/time';
import { DefinitionList, PageHeader } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { saveResearchToolAddress, saveTimeZone } from './actions';
import { AddressForm } from './address-form';
import { zoneChoices } from './zone-choices';
import { ZoneForm } from './zone-form';

import type { DisplaySettings } from './queries';
import type { ReactNode } from 'react';

export type DisplayScreenProps = Readonly<{
  settings: DisplaySettings;
  /** The zone that the address asks to choose at first, the device's that the offer proposed. */
  requested: string | string[] | undefined;
}>;

/**
 * The display settings (IHM-14, IHM-44): the owner's time zone, saved only through the
 * announcement of the schedules it moves (TRV-27), with the instant of its last change
 * named in the zone in force (CL-IHM-04); and the research tool address.
 */
export function DisplayScreen({ settings, requested }: DisplayScreenProps): ReactNode {
  const { zone, address, schedules } = settings;
  const { options, preselected } = zoneChoices(zone.value, requested);
  const changedAt = zone.lastChangedAt;
  return (
    <div className="flex flex-col gap-8">
      <PageHeader title={sentence('interface.display')} />
      <ZoneForm
        action={saveTimeZone}
        zone={{ value: zone.value, version: zone.version }}
        options={options}
        preselected={preselected}
        schedules={schedules}
      />
      <DefinitionList
        items={[
          {
            term: sentence('interface.zoneLastChanged'),
            details:
              changedAt === null
                ? sentence('interface.neverChanged')
                : formatInstant(changedAt, zone.value, 'full'),
          },
        ]}
      />
      <AddressForm
        action={saveResearchToolAddress}
        address={{ value: address.value, version: address.version }}
      />
    </div>
  );
}
