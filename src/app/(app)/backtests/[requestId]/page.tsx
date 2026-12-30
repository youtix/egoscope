import { notFound } from 'next/navigation';
import { Suspense } from 'react';

import { guardScreen, paths } from '@/lib/navigation';
import { PageHeader, Skeleton } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { AttachedEventsBlock } from './attached-events-block';
import { PromptBlock } from './prompt-block';
import { RequestBlock, requestZoneStatement } from './request-block';
import { requestIdOf } from './request-id';

import type { ReactNode } from 'react';

/**
 * A backtest request, /backtests/[requestId] (module map section 3.3, IHM-27): the
 * statement of the zone its times are written in (CL-IHM-04), then its blocks. An address
 * that names no request is a missing page before any read (CL-IHM-19).
 */
export default async function RequestPage({
  params,
}: Readonly<PageProps<'/backtests/[requestId]'>>): Promise<ReactNode> {
  const { requestId } = await params;
  const id = requestIdOf(requestId);
  if (id === null) {
    notFound();
  }
  await guardScreen(paths.request(id));
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={sentence('interface.request')}
        description={await requestZoneStatement()}
      />
      <Suspense fallback={<Skeleton label={sentence('interface.loadingScreen')} />}>
        <RequestBlock requestId={id} />
      </Suspense>

      <PromptBlock requestId={id} />

      <Suspense fallback={<Skeleton label={sentence('interface.loadingScreen')} />}>
        <AttachedEventsBlock requestId={id} />
      </Suspense>
    </div>
  );
}
