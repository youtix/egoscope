'use client';

import { useState } from 'react';

import { useOnlineStatus } from '@/lib/offline';
import { formatZoneName, isSameTimeZone } from '@/lib/time';
import {
  ChangedElsewhereNotice,
  ConfirmDialog,
  DefinitionList,
  Form,
  FormField,
  Notice,
  Select,
} from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { announcement } from './announcement';
import { ZONE_FIELD } from './form-fields';
import { useSettingAction } from './use-setting-action';

import type { WrittenSchedules } from './announcement';
import type { ShownSetting } from './form-fields';
import type { SettingAction } from './use-setting-action';
import type { ConnectivityMode } from '@/lib/offline';
import type { SelectOption } from '@/lib/ui';
import type { ReactNode } from 'react';

export type ZoneFormProps = Readonly<{
  /** The Server Action that saves the zone. */
  action: SettingAction;
  /** The owner's zone in force, and its version. */
  zone: ShownSetting;
  /** Every zone the owner may choose, the one in force among them. */
  options: readonly SelectOption[];
  /** The zone chosen at first: the one in force, or the device's that the offer proposed. */
  preselected: string;
  /** The clock times of the scheduled tasks, which the zone moves. */
  schedules: WrittenSchedules;
}>;

/** Why the announcement cannot open: offline (IHM-58), or no other zone chosen than the one in force. */
function unavailability(mode: ConnectivityMode, chosen: string, inForce: string) {
  if (mode === 'offline') {
    return sentence('interface.unavailableOffline');
  }
  return isSameTimeZone(chosen, inForce) ? sentence('interface.zoneUnchanged') : undefined;
}

/**
 * The owner's time zone (IHM-14): a list of every zone, the one in force or the device's
 * that the offer proposed chosen at first. Its button opens the announcement of TRV-27,
 * which lists the clock times of the scheduled tasks in the new zone and, in Lot 2, recalls
 * what the collection times set (CA-TRV-40); only its confirmation saves the zone, and
 * Cancel saves nothing (CL-IHM-05). A zone changed elsewhere meanwhile shows beside the
 * owner's kept choice (CL-IHM-18); offline, the button says why it is unavailable (IHM-58).
 */
export function ZoneForm({
  action,
  zone,
  options,
  preselected,
  schedules,
}: ZoneFormProps): ReactNode {
  const [state, dispatch] = useSettingAction(action, zone.version);
  const [chosen, setChosen] = useState(preselected);
  const mode = useOnlineStatus();
  const inForce = state.current?.value ?? zone.value;
  const told = announcement(schedules, chosen);
  const reason = unavailability(mode, chosen, inForce);
  return (
    <Form
      action={dispatch}
      errors={state.errors}
      message={state.message}
      errorSummaryTitle={sentence('interface.timeZoneNotSaved')}
    >
      <Notice
        tone="success"
        message={state.saved === true ? sentence('interface.timeZoneSaved') : undefined}
      />
      {state.current !== undefined && (
        <ChangedElsewhereNotice
          title={sentence('interface.changedElsewhereTitle')}
          message={sentence('interface.changedElsewhereMessage')}
          currentVersionTitle={sentence('interface.currentVersionTitle')}
        >
          <DefinitionList
            items={[
              {
                term: sentence('interface.timeZone'),
                details: formatZoneName(state.current.value),
              },
            ]}
          />
        </ChangedElsewhereNotice>
      )}
      <FormField name={ZONE_FIELD} label={sentence('interface.timeZone')}>
        <Select options={options} defaultValue={preselected} onValueChange={setChosen} />
      </FormField>
      <div>
        <ConfirmDialog
          triggerLabel={sentence('interface.changeTimeZone')}
          title={sentence('interface.timeZoneChangeTitle', { zone: formatZoneName(chosen) })}
          description={sentence('interface.timeZoneChangeDescription')}
          confirmLabel={sentence('interface.saveTimeZone')}
          cancelLabel={sentence('interface.keepTimeZone')}
          {...(reason !== undefined && { disabledReason: reason })}
        >
          <ul className="list-disc pl-6">
            {told.lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          {told.reminder !== undefined && <p>{told.reminder}</p>}
        </ConfirmDialog>
      </div>
    </Form>
  );
}
