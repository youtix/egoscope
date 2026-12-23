import { Suspense } from 'react';

import { guardScreen, paths } from '@/lib/navigation';
import { PageHeader, Skeleton } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { SheetBlock, sheetZoneStatement } from './sheet-block';
import { TrendBlock } from './trend-block';
import { VersionsBlock } from './versions-block';

import type { ReactNode } from 'react';

/**
 * The sheet of a type, /types/[typeId] (module map section 3.3, IHM-31): the statement of
 * the zone its times are written in (CL-IHM-04), then its blocks.
 */
export default async function TypeSheetPage({
  params,
}: Readonly<PageProps<'/types/[typeId]'>>): Promise<ReactNode> {
  const { typeId } = await params;
  await guardScreen(paths.typeSheet(typeId));
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={sentence('interface.typeSheet')}
        description={await sheetZoneStatement()}
      />
      <Suspense fallback={<Skeleton label={sentence('interface.loadingScreen')} />}>
        <SheetBlock typeId={typeId} />
      </Suspense>

      <Suspense fallback={<Skeleton label={sentence('interface.loadingScreen')} />}>
        <VersionsBlock typeId={typeId} />
      </Suspense>

      <TrendBlock typeId={typeId} />

      {/* --- Slot: occurrences-block.tsx (Lot 2), which the players-taxonomy area adds --- */}
    </div>
  );
}
