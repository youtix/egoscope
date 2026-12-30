import { Suspense } from 'react';

import { guardScreen, paths } from '@/lib/navigation';
import { PageHeader, Skeleton } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { ReviewList } from './review-list';

import type { ReactNode } from 'react';

/**
 * /types/[typeId]/review-events, the events to review of a type (module map section 3.3;
 * TAX-25, TAX-29): the events that a narrowing, a merge or a split of the type left to
 * requalify or to distribute, each with its choices, read once the session is checked.
 */
export default async function EventsToReviewPage({
  params,
}: Readonly<PageProps<'/types/[typeId]/review-events'>>): Promise<ReactNode> {
  const { typeId } = await params;
  await guardScreen(paths.eventsToReview(typeId));
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={sentence('interface.eventsToReview')} />
      <Suspense fallback={<Skeleton label={sentence('interface.loadingScreen')} />}>
        <ReviewList typeId={typeId} />
      </Suspense>
    </div>
  );
}
