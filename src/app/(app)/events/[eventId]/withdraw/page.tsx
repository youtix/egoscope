import { notFound } from 'next/navigation';
import { Suspense } from 'react';

import { eventIdOf } from '@/lib/events';
import { guardScreen, paths } from '@/lib/navigation';
import { PageHeader, Skeleton } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { withdrawEventAction } from './actions';
import { WithdrawBlock } from './withdraw-block';
import { WithdrawView } from './withdraw-view';

import type { ReactNode } from 'react';

/**
 * /events/[eventId]/withdraw, "Withdraw and erase this event" (module map section 3.3;
 * DSN-26, DSN-28, IHM-68): what disappears, the limits and the confirmation, then the
 * result, which the view keeps above the block that reads the event. A segment that names
 * no event, or an event that no longer exists, shows the one generic page (CL-DSN-05).
 */
export default async function WithdrawEventPage({
  params,
}: Readonly<PageProps<'/events/[eventId]/withdraw'>>): Promise<ReactNode> {
  const { eventId: segment } = await params;
  const eventId = eventIdOf(segment) ?? notFound();
  await guardScreen(paths.withdrawEvent(eventId));
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={sentence('interface.withdrawEvent')} />
      <WithdrawView action={withdrawEventAction.bind(null, eventId)}>
        <Suspense fallback={<Skeleton label={sentence('interface.loadingScreen')} />}>
          <WithdrawBlock eventId={eventId} />
        </Suspense>
      </WithdrawView>
    </div>
  );
}
