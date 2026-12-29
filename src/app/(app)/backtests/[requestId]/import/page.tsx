import { notFound } from 'next/navigation';
import { Suspense } from 'react';

import { guardScreen, paths } from '@/lib/navigation';
import { PageHeader, Skeleton } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { importAddressOf } from './import-address';
import { ImportBlock, importZoneStatement } from './import-block';

import type { ReactNode } from 'react';

/**
 * The import of a research result, /backtests/[requestId]/import (module map section 3.3,
 * IHM-28), with the summary of the saved import that its address may name (IHM-30): the
 * statement of the zone its times are written in (CL-IHM-04), then its block. A malformed
 * address is a missing page before any read (CL-IHM-19).
 */
export default async function ImportPage({
  params,
  searchParams,
}: Readonly<PageProps<'/backtests/[requestId]/import'>>): Promise<ReactNode> {
  const { requestId } = await params;
  const address = importAddressOf(requestId, await searchParams);
  if (address === null) {
    notFound();
  }
  await guardScreen(
    address.importId === null
      ? paths.importResult(address.requestId)
      : paths.importSummary(address.requestId, address.importId),
  );
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={sentence('interface.importScreen')}
        description={await importZoneStatement()}
      />
      <Suspense fallback={<Skeleton label={sentence('interface.loadingScreen')} />}>
        <ImportBlock address={address} />
      </Suspense>
    </div>
  );
}
