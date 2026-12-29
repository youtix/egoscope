import { Suspense } from 'react';

import { guardScreen, paths } from '@/lib/navigation';
import { PageHeader, Skeleton } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { EditScreen } from './edit-screen';

import type { ReactNode } from 'react';

/**
 * /types/[typeId]/edit, the edit of a type's sheet (module map section 3.3; TAX-01, TAX-20,
 * TAX-21, TAX-22): a proposal edited freely or a validated sheet modified with its
 * qualification, read once the session is checked.
 */
export default async function EditTypeSheetPage({
  params,
}: Readonly<PageProps<'/types/[typeId]/edit'>>): Promise<ReactNode> {
  const { typeId } = await params;
  await guardScreen(paths.editTypeSheet(typeId));
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={sentence('interface.editTypeSheet')} />
      <Suspense fallback={<Skeleton label={sentence('interface.loadingScreen')} />}>
        <EditScreen typeId={typeId} />
      </Suspense>
    </div>
  );
}
