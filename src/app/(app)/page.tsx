import { Suspense } from 'react';

import { guardScreen, paths } from '@/lib/navigation';
import { PageHeader } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { FirstLaunch } from './first-launch';
import { InProgressBanner } from './in-progress-banner';
import { TodoListBlock } from './todo-list';

import type { ReactNode } from 'react';

/**
 * The placeholder of a screen of module map section 3.3, until its task replaces it:
 * /.
 */
export default async function HomePage(): Promise<ReactNode> {
  await guardScreen(paths.home());
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={sentence('interface.home')}
        // --- Slot: the statement of the zone in use, "Times in Paris time" (CL-IHM-04),
        // a description that this page's area writes
      />
      <Suspense fallback={null}>
        <InProgressBanner />
      </Suspense>

      {/* --- Slot: system-banners.tsx, which the interface area adds --- */}

      {/* --- Slot: todo-list.tsx, which the interface area adds --- */}
      <Suspense fallback={null}>
        <TodoListBlock />
      </Suspense>

      {/* --- Slot: open-alerts.tsx (Lot 2), which the alerts-tracking-telegram area adds --- */}

      {/* --- Slot: last-updates.tsx, which the interface area adds --- */}

      <FirstLaunch />
    </div>
  );
}
