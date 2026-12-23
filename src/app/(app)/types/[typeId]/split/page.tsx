import { notFound } from 'next/navigation';

import { guardScreen, paths } from '@/lib/navigation';
import { PageHeader } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { splitTypeAction } from './actions';
import { SplitScreen } from './split-form';
import { readSplitScreen } from './split-read';

import type { ReactNode } from 'react';

/**
 * /types/[typeId]/split, the split of a type (module map section 3.3; TAX-29, IHM-31): the
 * type as it stands, read once the session is checked, and for a validated research type
 * the form of its new sheets, which the server renders. An address that names
 * no type is a missing page (CL-IHM-19).
 */
export default async function SplitPage({
  params,
}: Readonly<PageProps<'/types/[typeId]/split'>>): Promise<ReactNode> {
  const { typeId } = await params;
  await guardScreen(paths.splitType(typeId));
  const read = await readSplitScreen(typeId);
  if (read === null) {
    notFound();
  }
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={sentence('interface.split')} />
      <SplitScreen
        action={splitTypeAction}
        original={read.original}
        sheets={read.sheets}
        coversMore={read.coversMore}
      />
    </div>
  );
}
