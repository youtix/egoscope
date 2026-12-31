import { notFound } from 'next/navigation';
import { Suspense } from 'react';

import { guardScreen, paths } from '@/lib/navigation';
import { GlossaryTerm, PageHeader, Skeleton } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { SheetBlock } from './sheet-block';
import { requestedSheetId } from './sheet-id';

import type { ReactNode } from 'react';

/**
 * An alert sheet, /alerts/[sheetId] (module map section 3.3, IHM-34): its title, then its
 * block. A Lot 2 screen, not found while the lot is 1 (IHM-16); an address that names no
 * sheet is a missing page before any guard or read (CL-IHM-19).
 */
export default async function AlertSheetPage({
  params,
}: Readonly<PageProps<'/alerts/[sheetId]'>>): Promise<ReactNode> {
  const id = await requestedSheetId(params);
  if (id === null) {
    notFound();
  }
  await guardScreen(paths.alertSheet(id));
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={<GlossaryTerm term="alertSheet" />} />
      <Suspense fallback={<Skeleton label={sentence('interface.loadingScreen')} />}>
        <SheetBlock sheetId={id} />
      </Suspense>
    </div>
  );
}
