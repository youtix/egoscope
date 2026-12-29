import { StatusPill } from '@/lib/ui';
import { label, sentence } from '@/lib/wording';

import type { ServiceStatus } from '@/lib/incidents';
import type { Tone } from '@/lib/ui';
import type { ReactNode } from 'react';

const TONES: Readonly<Record<ServiceStatus, Tone>> = {
  normal: 'success',
  degraded: 'warning',
  unavailable: 'danger',
};

/** The status of a service, in words with its tone; null, a status that cannot be read, is "Unknown" (TRV-46, IHM-61). */
export function ServiceStatusPill({
  status,
}: Readonly<{ status: ServiceStatus | null }>): ReactNode {
  return status === null ? (
    <StatusPill label={sentence('interface.unknownValue')} />
  ) : (
    <StatusPill label={label('ServiceStatus', status)} tone={TONES[status]} />
  );
}
