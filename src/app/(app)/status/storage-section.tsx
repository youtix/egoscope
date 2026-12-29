import { computeEstimate, databaseVolume } from '@/lib/quotas';
import { formatInstant } from '@/lib/time';
import { Card, DefinitionList, StatusPill } from '@/lib/ui';
import { formatDecimal, formatMegabytes, formatUsageShare, label, sentence } from '@/lib/wording';

import { statusContext } from './queries';

import type { ComputeEstimate, DatabaseVolume } from '@/lib/quotas';
import type { ReactNode } from 'react';

const HOUR_DECIMALS = 1;

/** The megabytes used of the capacity and their share, or that the capacity is not entered yet (TRV-07). */
function volumeText({ usedBytes, capacityBytes }: DatabaseVolume): string {
  const used = formatMegabytes(usedBytes);
  return capacityBytes === null
    ? sentence('crossCutting.statusVolumeUsed', { used })
    : sentence('crossCutting.statusVolumeOfCapacity', {
        used,
        capacity: formatMegabytes(capacityBytes),
        share: formatUsageShare(usedBytes, capacityBytes),
      });
}

/** The hours used of the month's limit and when the month renews, or that the limit is not entered yet (CL-TRV-12). */
function computeText({ computeHours, limitHours, month }: ComputeEstimate, zone: string): string {
  const used = formatDecimal(computeHours, HOUR_DECIMALS);
  return limitHours === null
    ? sentence('crossCutting.statusComputeUsed', { used })
    : sentence('crossCutting.statusComputeOfLimit', {
        used,
        limit: formatDecimal(limitHours, HOUR_DECIMALS),
        date: formatInstant(month.end, zone, 'short'),
      });
}

/** A use in words, its warning when it has one, and what the section says of it. */
function Use({
  text,
  warning,
  children,
}: Readonly<{ text: string; warning: string | null; children?: ReactNode }>): ReactNode {
  return (
    <div className="flex flex-col items-start gap-1">
      <p>{text}</p>
      {warning !== null && <StatusPill label={warning} tone="warning" />}
      {children}
    </div>
  );
}

/**
 * The storage on the status screen (TRV-07, TRV-46): the volume of the database against its
 * capacity and the month's compute against its limit, each with its warning, as measured when
 * the screen is read, never from the incidents, which follow at the next daily purge. While
 * the volume warns, it says that the app deletes none of the owner's data to free space.
 */
export async function StorageSection(): Promise<ReactNode> {
  const { db, zone, at } = await statusContext();
  const [volume, compute] = await Promise.all([databaseVolume(db), computeEstimate(db, at)]);
  return (
    <Card title={sentence('crossCutting.statusStorage')}>
      <DefinitionList
        items={[
          {
            term: sentence('crossCutting.statusDatabaseVolume'),
            details: (
              <Use
                text={volumeText(volume)}
                warning={volume.warning ? label('VolumeStatus', 'warning') : null}
              >
                {volume.warning && <p>{sentence('crossCutting.statusNothingDeleted')}</p>}
              </Use>
            ),
          },
          {
            term: sentence('crossCutting.statusDatabaseCompute'),
            details: (
              <Use
                text={computeText(compute, zone)}
                warning={compute.warning ? label('QuotaStatus', 'warning') : null}
              >
                <p className="text-ink-muted">{sentence('crossCutting.statusOwnEstimate')}</p>
              </Use>
            ),
          },
        ]}
      />
    </Card>
  );
}
