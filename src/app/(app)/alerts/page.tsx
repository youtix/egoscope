import { notFound } from 'next/navigation';

import { guardScreen, isLotActive, paths } from '@/lib/navigation';

import { AlertList } from './alert-list';
import { readAlerts } from './queries';

import type { ReactNode } from 'react';

/**
 * /alerts, the alert history (module map section 3.3; IHM-33, ALE-28), a Lot 2 screen, not
 * found while the lot is 1 (IHM-16): the sheets that the address's filters keep, read once
 * the session is checked. It only reads.
 */
export default async function AlertsPage({
  searchParams,
}: Readonly<PageProps<'/alerts'>>): Promise<ReactNode> {
  if (!isLotActive(2)) {
    notFound();
  }
  await guardScreen(paths.alerts());
  return <AlertList screen={await readAlerts(await searchParams)} />;
}
