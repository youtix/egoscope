import { Suspense } from 'react';

import { guardScreen, paths } from '@/lib/navigation';
import { PageHeader } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { FirstLaunch } from './first-launch';
import { InProgressBanner } from './in-progress-banner';
import { LastUpdates } from './last-updates';
import { OpenAlertsBlock } from './open-alerts';
import { SystemBanners } from './system-banners';
import { TodoListBlock } from './todo-list';
import { zoneStatement } from './zone-statement';

import type { ReactNode } from 'react';

/**
 * Home (IHM-19, module map section 3.4): what waits for the owner, in a fixed order, the
 * request in progress, the system banners, the to-do list, the open alert sheets, the last
 * updates, then the first-launch block, under the statement of the zone of its times
 * (CL-IHM-04).
 */
export default async function HomePage(): Promise<ReactNode> {
  await guardScreen(paths.home());
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={sentence('interface.home')} description={await zoneStatement()} />
      <Suspense fallback={null}>
        <InProgressBanner />
      </Suspense>

      <Suspense fallback={null}>
        <SystemBanners />
      </Suspense>

      {/* --- Slot: todo-list.tsx, which the interface area adds --- */}
      <Suspense fallback={null}>
        <TodoListBlock />
      </Suspense>

      <Suspense fallback={null}>
        <OpenAlertsBlock />
      </Suspense>

      <Suspense fallback={null}>
        <LastUpdates />
      </Suspense>

      <FirstLaunch />
    </div>
  );
}
