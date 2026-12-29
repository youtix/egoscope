'use client';

import { useRouter } from 'next/navigation';

import { useOnlineStatus } from '@/lib/offline';
import { Button } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import type { ReactNode } from 'react';

/**
 * "Refresh Home" (IHM-19): reads the data of Home again when the owner presses it, never on a
 * timer (IHM-04), and asks for no run of the statistics update, which belongs to the status
 * page. Offline it is unavailable and says why (IHM-58).
 */
export function RefreshButton(): ReactNode {
  const router = useRouter();
  const isOffline = useOnlineStatus() === 'offline';
  return (
    <Button
      label={sentence('interface.refreshHome')}
      {...(isOffline && { disabledReason: sentence('interface.unavailableOffline') })}
      onClick={() => {
        router.refresh();
      }}
    />
  );
}
